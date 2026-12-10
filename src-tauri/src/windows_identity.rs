use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::{null_mut, NonNull},
};
use windows_sys::Win32::{
    Foundation::{LocalFree, HANDLE, INVALID_HANDLE_VALUE},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        },
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, RevertToSelf,
        TokenIntegrityLevel, TokenSessionId, TokenUser, PSID, SECURITY_ATTRIBUTES,
        TOKEN_INFORMATION_CLASS, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TOKEN_USER,
    },
    System::{
        Pipes::ImpersonateNamedPipeClient,
        Threading::{
            GetCurrentProcess, GetCurrentThread, OpenProcess, OpenProcessToken, OpenThreadToken,
            PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

#[derive(Clone, PartialEq, Eq)]
pub struct Identity {
    pub sid: String,
    pub session: u32,
    integrity: u32,
}

impl Identity {
    pub fn current() -> io::Result<Self> {
        Self::process(unsafe { GetCurrentProcess() })
    }

    pub fn for_process_id(id: u32) -> io::Result<Self> {
        let process =
            owned_handle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) })?;
        Self::process(process.as_raw_handle())
    }

    fn process(process: HANDLE) -> io::Result<Self> {
        let mut token = null_mut();
        success(unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) })?;
        Self::token(&owned_handle(token)?)
    }

    pub fn pipe_client(pipe: HANDLE) -> io::Result<Self> {
        // The authenticated context is that of the hello byte read by the
        // pipe server. This synchronous scope must never cross an await.
        success(unsafe { ImpersonateNamedPipeClient(pipe) })?;
        let result = (|| {
            let mut token = null_mut();
            success(unsafe { OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut token) })?;
            Self::token(&owned_handle(token)?)
        })();
        if unsafe { RevertToSelf() } == 0 {
            // Continuing this worker with the client's token is unsafe.
            std::process::abort();
        }
        result
    }

    fn token(token: &OwnedHandle) -> io::Result<Self> {
        let user = token_information(token, TokenUser)?;
        let sid = sid_string(unsafe { (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid })?;
        let label = token_information(token, TokenIntegrityLevel)?;
        let integrity = unsafe {
            let sid = (*label.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
            let last = (*GetSidSubAuthorityCount(sid))
                .checked_sub(1)
                .ok_or_else(|| io::Error::other("Missing Windows integrity level"))?;
            *GetSidSubAuthority(sid, u32::from(last))
        };
        let session = token_information(token, TokenSessionId)?;
        Ok(Self {
            sid,
            integrity,
            session: unsafe { *session.as_ptr().cast::<u32>() },
        })
    }
}

fn token_information(
    token: &OwnedHandle,
    class: TOKEN_INFORMATION_CLASS,
) -> io::Result<Vec<usize>> {
    let mut length = 0;
    unsafe {
        GetTokenInformation(token.as_raw_handle(), class, null_mut(), 0, &mut length);
    }
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    // TOKEN_USER and TOKEN_MANDATORY_LABEL contain aligned native pointers.
    let mut buffer = vec![0usize; (length as usize).div_ceil(std::mem::size_of::<usize>())];
    success(unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            class,
            buffer.as_mut_ptr().cast(),
            length,
            &mut length,
        )
    })?;
    Ok(buffer)
}

fn sid_string(sid: PSID) -> io::Result<String> {
    let mut value = null_mut();
    success(unsafe { ConvertSidToStringSidW(sid, &mut value) })?;
    let len = (0..)
        .take_while(|&index| unsafe { *value.add(index) != 0 })
        .count();
    let result = String::from_utf16(unsafe { std::slice::from_raw_parts(value, len) })
        .map_err(io::Error::other);
    unsafe {
        LocalFree(value.cast());
    }
    result
}

pub fn success(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn owned_handle(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}

pub struct SecurityDescriptor(SECURITY_ATTRIBUTES);

impl SecurityDescriptor {
    pub fn new(user: &Identity) -> io::Result<Self> {
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;SY)(A;;GA;;;{})", user.sid)
            .encode_utf16()
            .chain([0])
            .collect();
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            ..Default::default()
        };
        success(unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut attributes.lpSecurityDescriptor,
                null_mut(),
            )
        })?;
        Ok(Self(attributes))
    }

    pub fn attributes(&mut self) -> NonNull<SECURITY_ATTRIBUTES> {
        NonNull::from(&mut self.0)
    }
}

impl Drop for SecurityDescriptor {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0.lpSecurityDescriptor);
        }
    }
}
