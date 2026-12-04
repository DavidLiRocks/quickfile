//! Per-process descriptor budget for GUI launches (launchctl soft limit may be
//! 256). Never changes launchctl, the hard limit, or another process's limits.
pub const TARGET_SOFT: u64 = 32_768;
pub const MINIMUM_SOFT: u64 = 2_048;
#[derive(Clone, Debug)]
pub struct FdBudget {
    pub previous_soft: u64,
    pub actual_soft: u64,
    pub hard: u64,
}
/// Native startup calls before creating Broker/bulk services. Standalone callers
/// and restricted-child probes must invoke this themselves, before registration.
pub fn initialize_process_fd_budget() -> Result<FdBudget, &'static str> {
    let mut before = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut before) } != 0 {
        return Err("FD_BUDGET_UNAVAILABLE");
    }
    let desired = (TARGET_SOFT as libc::rlim_t).min(before.rlim_max);
    if before.rlim_cur < desired {
        let requested = libc::rlimit {
            rlim_cur: desired,
            rlim_max: before.rlim_max,
        };
        // Verify the actual postcondition even if setrlimit reports an error.
        let _ = unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &requested) };
    }
    let mut after = before;
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut after) } != 0
        || after.rlim_max != before.rlim_max
        || after.rlim_cur < MINIMUM_SOFT as libc::rlim_t
    {
        return Err("FD_BUDGET_UNAVAILABLE");
    }
    Ok(FdBudget {
        previous_soft: before.rlim_cur,
        actual_soft: after.rlim_cur,
        hard: after.rlim_max,
    })
}
