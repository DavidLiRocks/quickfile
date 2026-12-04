//! Dedicated executable: only THIS process changes its soft descriptor limit.
use crate::broker::{
    bulk_open::*,
    save::{SaveBeginRequest, SaveResult},
    Broker,
};
use crate::contracts03::{
    bulk::{BulkAck, CancelBatch},
    Counter, Id,
};
use serde::Serialize;
use serde_json::json;
use std::{collections::BTreeMap, fs, io::Write, path::PathBuf, sync::Arc};
use uuid::Uuid;

#[derive(Clone, Serialize)]
struct Owner {
    id: String,
    registration: String,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
struct ProcFd {
    fd: i32,
    kind: u32,
}
#[link(name = "proc")]
unsafe extern "C" {
    fn proc_pidinfo(pid: i32, flavor: i32, arg: u64, buffer: *mut libc::c_void, size: i32) -> i32;
}
fn fds() -> Vec<i32> {
    assert_eq!(std::mem::size_of::<ProcFd>(), 8);
    let needed = unsafe { proc_pidinfo(std::process::id() as i32, 1, 0, std::ptr::null_mut(), 0) };
    assert!(needed >= 0, "proc_pidinfo size failed");
    let mut buffer = vec![ProcFd::default(); needed as usize / 8 + 32];
    let bytes = unsafe {
        proc_pidinfo(
            std::process::id() as i32,
            1,
            0,
            buffer.as_mut_ptr().cast(),
            (buffer.len() * 8) as i32,
        )
    };
    assert!(
        bytes >= 0 && bytes as usize <= buffer.len() * 8 && bytes % 8 == 0,
        "proc_pidinfo list failed"
    );
    let mut result: Vec<_> = buffer[..bytes as usize / 8]
        .iter()
        .map(|item| item.fd)
        .collect();
    result.sort();
    result
}
fn emit(value: serde_json::Value) {
    println!("{value}");
    std::io::stdout().flush().unwrap();
}
fn sample(phase: &str) {
    let fds = fds();
    emit(
        json!({"event":"fd-sample","phase":phase,"count":fds.len(),"fds":fds,"observer":"read-only kernel PROC_PIDLISTFDS; opens no observer fd"}),
    );
}
fn acknowledgement(batch: &str, index: u64) -> BulkAck {
    BulkAck {
        batch_id: Id(batch.into()),
        operation_id: Id(Uuid::new_v4().to_string()),
        segment_index: Counter(index),
    }
}
fn cancellation(batch: &str) -> CancelBatch {
    CancelBatch {
        batch_id: Id(batch.into()),
        operation_id: Id(Uuid::new_v4().to_string()),
    }
}
fn old_read_and_save(broker: &Broker, owner: &Owner, base: &str, path: &PathBuf) {
    let retained = broker.retain_text_baseline(&owner.id, &owner.registration, base);
    let readable = broker
        .begin_text_read(&owner.id, &owner.registration, 9)
        .map(|lease| {
            let result = broker.read(&lease.read_token, 0, lease.size_bytes);
            broker.end(&lease.read_token);
            result.is_ok()
        });
    let bytes = b"dirty draft preserved after low-fd cancellation\n";
    let begin = broker.begin_document_save(SaveBeginRequest {
        document_id: owner.id.clone(),
        registration_id: owner.registration.clone(),
        save_operation_id: Uuid::new_v4().to_string(),
        buffer_revision: 17,
        base_version: base.into(),
        byte_length: bytes.len() as u64,
        sha256: crate::broker::text_read::sha256(bytes),
        overwrite_conflict_token: None,
    });
    let result = match begin {
        Ok(SaveResult::Pending { save_token, .. }) => {
            let _ = broker.write_document_save_chunk(&save_token, 0, bytes);
            broker.commit_document_save(&save_token)
        }
        other => other,
    };
    let saved = matches!(
        &result,
        Ok(SaveResult::Committed {
            buffer_revision: 17,
            ..
        })
    ) && fs::read(path).is_ok_and(|actual| actual == bytes);
    emit(
        json!({"event":"old-owner-after-cancel","baselineRetained":retained.is_ok(),"readable":readable,"saved":saved,"saveResult":format!("{result:?}")}),
    );
}

pub fn run() {
    let args: Vec<_> = std::env::args().collect();
    let mode = &args[1];
    let layout = &args[2];
    let count: usize = args[3].parse().unwrap();
    let root = PathBuf::from(&args[4]);
    let mut original = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut original) },
        0
    );
    let original_fds = fds();
    let limited = libc::rlimit {
        rlim_cur: 256,
        rlim_max: if mode == "low-hard" {
            256
        } else {
            original.rlim_max
        },
    };
    assert_eq!(
        unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &limited) },
        0,
        "child-only setrlimit failed"
    );
    let mut actual = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut actual) },
        0
    );
    assert_eq!(actual.rlim_cur, 256);
    assert_eq!(actual.rlim_max, limited.rlim_max);
    emit(
        json!({"event":"child-environment","pid":std::process::id(),"mode":mode,"layout":layout,"inputs":count,"beforeSoft":original.rlim_cur.to_string(),"beforeHard":original.rlim_max.to_string(),"soft":actual.rlim_cur.to_string(),"hard":actual.rlim_max.to_string(),"beforeFdCount":original_fds.len(),"scope":"THIS dedicated process only; no launchctl/global/user app changes"}),
    );
    if std::env::var_os("QF_M03_FD_INITIALIZE").is_some() || mode == "low-hard" {
        let before = fds();
        let result = crate::fd_budget::initialize_process_fd_budget();
        let mut after = actual;
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut after) },
            0
        );
        emit(
            json!({"event":"production-fd-budget","beforeSoft":actual.rlim_cur.to_string(),"beforeHard":actual.rlim_max.to_string(),"result":match &result{Ok(value)=>json!({"previous_soft":value.previous_soft,"actual_soft":value.actual_soft,"hard":value.hard}),Err(code)=>json!({"error":code})},"afterSoft":after.rlim_cur.to_string(),"afterHard":after.rlim_max.to_string(),"fdBefore":before,"fdAfter":fds()}),
        );
        assert_eq!(
            after.rlim_max, actual.rlim_max,
            "production API changed child hard limit"
        );
        if mode == "low-hard" {
            assert_eq!(result.unwrap_err(), "FD_BUDGET_UNAVAILABLE");
            assert!(
                !root.exists(),
                "failed startup must not create fixtures/session"
            );
            emit(
                json!({"event":"summary","mode":mode,"layout":layout,"inputs":count,"registeredInputs":0,"errors":{"FD_BUDGET_UNAVAILABLE":1},"beforeFdCount":original_fds.len(),"finalFdCount":fds().len(),"fdDelta":fds().len() as i64-original_fds.len() as i64,"sessionOrFixtureCreated":root.exists(),"noGlobalSettingChanged":true,"scaleVerdict":"explicit-startup-error-no-Broker-or-session-created"}),
            );
            return;
        }
        let value = result.unwrap();
        assert_eq!(value.previous_soft, 256);
        assert_eq!(value.actual_soft, after.rlim_cur);
        assert!(value.actual_soft >= 2048);
    }
    fs::create_dir_all(&root).unwrap();
    let mut paths = Vec::new();
    for index in 0..count {
        let parent = if layout == "multi" {
            root.join(format!("dir-{index:05}"))
        } else {
            root.clone()
        };
        fs::create_dir_all(&parent).unwrap();
        let path = parent.join(format!("file-{index:05}.md"));
        fs::write(&path, b"original fixture\n").unwrap();
        paths.push(path);
    }
    sample("fixtures-ready");
    let broker = Arc::new(Broker::default());
    let mut accepted: Vec<Owner> = Vec::new();
    let mut errors: BTreeMap<String, usize> = BTreeMap::new();
    let mut first_failed: Option<PathBuf> = None;
    let mut old: Option<(Owner, String)> = None;
    if mode == "cancel" || mode == "ack-cancel" {
        let dto = broker.register_document(&paths[0]).unwrap();
        let lease = broker
            .begin_text_read(&dto.id, &dto.registration_id, 1)
            .unwrap();
        broker
            .retain_text_baseline(&dto.id, &dto.registration_id, &lease.base_version)
            .unwrap();
        broker.end(&lease.read_token);
        old = Some((
            Owner {
                id: dto.id,
                registration: dto.registration_id,
            },
            lease.base_version,
        ));
    }
    sample("before-registration");
    if mode == "raw" {
        for (index, path) in paths.iter().enumerate() {
            match broker.register_document(path) {
                Ok(dto) => {
                    accepted.push(Owner {
                        id: dto.id.clone(),
                        registration: dto.registration_id.clone(),
                    });
                    emit(
                        json!({"event":"attempt","inputIndex":index,"status":"registered","documentId":dto.id,"registrationId":dto.registration_id}),
                    );
                }
                Err(code) => {
                    *errors.entry(code.clone()).or_default() += 1;
                    first_failed.get_or_insert_with(|| path.clone());
                    emit(
                        json!({"event":"attempt","inputIndex":index,"status":"failed","code":code}),
                    );
                }
            }
            if index % 128 == 127 {
                sample(&format!("register-{}", index + 1));
            }
        }
        sample("after-registration");
    } else {
        let port = Arc::new(BrokerRegistrationPort::new(broker.clone()));
        let service = BulkOpenService::new(port.clone());
        let batch = service
            .begin(service.capture_intent(Origin::Finder), paths.clone())
            .unwrap();
        let segments = if mode == "ack-all" {
            count.div_ceil(256)
        } else if mode == "ack-cancel" {
            2
        } else {
            1
        };
        for index in 0..segments {
            let segment = service
                .get_segment(&batch.batch_id.0, index as u64)
                .unwrap();
            sample(&format!("after-stage-{index}"));
            let should_ack = mode == "ack-all" || (mode == "ack-cancel" && index == 0);
            for failure in &segment.failures {
                let global = segment.global_input_offset.0 + failure.input_index.0;
                *errors.entry(failure.error.code.clone()).or_default() += 1;
                first_failed.get_or_insert_with(|| paths[global as usize].clone());
                emit(
                    json!({"event":"attempt","inputIndex":global,"status":"failed","code":failure.error.code}),
                );
            }
            if should_ack {
                let progress = service
                    .ack(acknowledgement(&batch.batch_id.0, index as u64))
                    .unwrap();
                emit(json!({"event":"ack","segmentIndex":index,"progress":progress}));
                for success in &segment.successes {
                    accepted.push(Owner {
                        id: success.document.id.0.clone(),
                        registration: success.document.registration_id.0.clone(),
                    });
                    emit(
                        json!({"event":"attempt","inputIndex":segment.global_input_offset.0+success.input_index.0,"status":"registered","documentId":success.document.id.0,"registrationId":success.document.registration_id.0}),
                    );
                }
                sample(&format!("after-ack-{index}"));
            } else {
                for success in &segment.successes {
                    emit(
                        json!({"event":"attempt","inputIndex":segment.global_input_offset.0+success.input_index.0,"status":"cancelled-before-ack","documentId":success.document.id.0}),
                    );
                }
            }
        }
        if mode != "ack-all" {
            let cancelled = service.cancel(cancellation(&batch.batch_id.0)).unwrap();
            emit(json!({"event":"cancel","progress":cancelled}));
            sample("after-cancel");
        }
        emit(
            json!({"event":"final-progress","progress":service.get_state(&batch.batch_id.0).unwrap()}),
        );
        drop(service);
        drop(port);
        sample("after-service-drop");
    }
    let accepted_before_release = accepted.len();
    // Capacity diagnosis: keep filesystem bytes/permissions and child limit
    // unchanged, release a small exact-owner set, then retry the first failure.
    if let Some(failed) = first_failed.as_ref() {
        let mut released = 0;
        for owner in accepted.iter().rev() {
            if old.as_ref().is_some_and(|(old, _)| old.id == owner.id) {
                continue;
            }
            broker.release_owned(&owner.id, Some(&owner.registration));
            released += 1;
            if released == 16 {
                break;
            }
        }
        sample("after-releasing-up-to-16-exact-owners");
        let retry = broker.register_document(failed);
        emit(
            json!({"event":"capacity-retry","released":released,"success":retry.is_ok(),"error":retry.as_ref().err(),"softUnchanged":256}),
        );
        if let Ok(dto) = retry {
            accepted.push(Owner {
                id: dto.id,
                registration: dto.registration_id,
            });
        }
    }
    for owner in &accepted {
        if old.as_ref().is_none_or(|(old, _)| old.id != owner.id) {
            broker.release_owned(&owner.id, Some(&owner.registration));
        }
    }
    sample("after-release-new");
    if let Some((owner, base)) = &old {
        old_read_and_save(&broker, owner, base, &paths[0]);
        broker.release_owned(&owner.id, Some(&owner.registration));
    }
    sample("after-release-all");
    drop(broker);
    sample("after-broker-drop");
    let final_fds = fds();
    emit(
        json!({"event":"summary","mode":mode,"layout":layout,"inputs":count,"registeredInputs":accepted_before_release,"errors":errors,"scaleVerdict":if mode=="raw" || mode=="ack-all"{if accepted_before_release==count{"all-inputs-registered"}else{"failed-valid-input-registration-under-child-fd-256"}}else{"cancellation-observed-separately"},"beforeFdCount":original_fds.len(),"finalFdCount":final_fds.len(),"fdDelta":final_fds.len() as i64-original_fds.len() as i64,"noGlobalSettingChanged":true}),
    );
}
