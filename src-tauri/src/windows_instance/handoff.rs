use crate::windows_identity::{owned_handle, success, Identity, SecurityDescriptor};
use std::{
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
    time::{Duration, Instant},
};
use tokio::time::sleep;
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
    System::Threading::{
        CreateEventW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE,
        SYNCHRONIZATION_SYNCHRONIZE,
    },
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Ticket {
    pub(super) previous: Uuid,
    pub(super) completed: Uuid,
}

impl Ticket {
    pub(super) fn encode(self) -> [u8; 32] {
        let mut bytes = [0; 32];
        bytes[..16].copy_from_slice(self.previous.as_bytes());
        bytes[16..].copy_from_slice(self.completed.as_bytes());
        bytes
    }

    pub(super) fn open(bytes: [u8; 32], user: &Identity) -> io::Result<(Option<Event>, Event)> {
        let (previous, completed) = bytes.split_at(16);
        let parse = |value| Uuid::from_slice(value).map_err(io::Error::other);
        let previous = parse(previous)?;
        let completed = parse(completed)?;
        if completed.is_nil() || completed == previous {
            return Err(io::Error::other("Invalid QuickFile handoff ticket."));
        }
        let previous = (!previous.is_nil())
            .then(|| Event::open(previous, user, SYNCHRONIZATION_SYNCHRONIZE))
            .transpose()?;
        Ok((previous, Event::open(completed, user, EVENT_MODIFY_STATE)?))
    }
}

pub(super) struct Event {
    pub(super) id: Uuid,
    handle: OwnedHandle,
}

fn event_name(id: Uuid, user: &Identity) -> Vec<u16> {
    format!(r"Local\QuickFile.{}.{}.open-handoff", user.sid, id)
        .encode_utf16()
        .chain([0])
        .collect()
}

impl Event {
    pub(super) fn create(user: &Identity) -> io::Result<Self> {
        let id = Uuid::new_v4();
        let name = event_name(id, user);
        let mut descriptor = SecurityDescriptor::new(user)?;
        let handle = owned_handle(unsafe {
            CreateEventW(descriptor.attributes().as_ptr(), 1, 0, name.as_ptr())
        })?;
        Ok(Self { id, handle })
    }

    fn open(id: Uuid, user: &Identity, access: u32) -> io::Result<Self> {
        let name = event_name(id, user);
        let handle = owned_handle(unsafe { OpenEventW(access, 0, name.as_ptr()) })?;
        Ok(Self { id, handle })
    }

    pub(super) async fn wait(&self, deadline: Instant) -> io::Result<()> {
        loop {
            match unsafe { WaitForSingleObject(self.handle.as_raw_handle(), 0) } {
                WAIT_OBJECT_0 => return Ok(()),
                WAIT_TIMEOUT if Instant::now() < deadline => sleep(Duration::from_millis(40)).await,
                WAIT_TIMEOUT => return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "An earlier QuickFile open request did not finish. This batch was not delivered. Try opening it again.",
                )),
                _ => return Err(io::Error::last_os_error()),
            }
        }
    }

    pub(super) fn signal(&self) {
        let _ = success(unsafe { SetEvent(self.handle.as_raw_handle()) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adjacent_senders_share_a_manual_reset_event_after_the_server_releases_it() {
        let user = Identity::current().unwrap();
        let first = Event::create(&user).unwrap();
        let second = Event::create(&user).unwrap();
        let (_, first_sender) = Ticket::open(
            Ticket {
                previous: Uuid::nil(),
                completed: first.id,
            }
            .encode(),
            &user,
        )
        .unwrap();
        let (predecessor, _) = Ticket::open(
            Ticket {
                previous: first.id,
                completed: second.id,
            }
            .encode(),
            &user,
        )
        .unwrap();
        drop(first);
        drop(second);
        let predecessor = predecessor.unwrap();
        assert_eq!(
            unsafe { WaitForSingleObject(predecessor.handle.as_raw_handle(), 0) },
            WAIT_TIMEOUT
        );
        first_sender.signal();
        drop(first_sender);
        assert_eq!(
            unsafe { WaitForSingleObject(predecessor.handle.as_raw_handle(), 0) },
            WAIT_OBJECT_0
        );
    }
}
