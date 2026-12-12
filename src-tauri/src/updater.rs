use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/FahadiF/LitheXPDF/releases/latest";
const MAX_RELEASE_JSON_BYTES: usize = 512 * 1024;
const MAX_MSI_DOWNLOAD_BYTES: usize = 64 * 1024 * 1024;
const MSI_MAGIC: &[u8; 8] = &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

#[derive(Serialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_notes: String,
    pub release_url: String,
    pub asset_name: Option<String>,
    pub asset_download_url: Option<String>,
    pub arch: String,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Deserialize, Clone)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

pub fn current_arch_label() -> &'static str {
    if cfg!(target_arch = "x86") {
        "x86"
    } else {
        "x64"
    }
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

pub fn is_trusted_update_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "api.github.com"
            | "github.com"
            | "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
    )
}

pub fn parse_https_url(url: &str) -> Result<(String, String), String> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| "Update URL must use HTTPS".to_string())?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if host_port.is_empty() || host_port.contains('@') || host_port.contains(':') {
        return Err("Update URL host is invalid".into());
    }
    if !is_trusted_update_host(host_port) {
        return Err(format!("Untrusted update host: {host_port}"));
    }
    Ok((host_port.to_string(), path.to_string()))
}

pub fn validate_external_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL length is invalid".into());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("URL contains invalid control characters".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
    {
        return Err("Only http://, https://, and mailto: links can be opened".into());
    }
    Ok(trimmed.to_string())
}

fn sanitize_msi_name(raw: &str) -> Result<String, String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default().trim();
    if base.is_empty() || base.len() > 160 {
        return Err("Invalid installer filename".into());
    }
    if !base.to_ascii_lowercase().ends_with(".msi") {
        return Err("Installer file must be an .msi package".into());
    }
    if !base
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
    {
        return Err("Installer filename contains unsupported characters".into());
    }
    Ok(base.to_string())
}

fn select_msi_asset<'a>(assets: &'a [GitHubAsset], arch: &str) -> Option<&'a GitHubAsset> {
    let token = format!("_{arch}_");
    let token_alt = format!("-{arch}");
    assets.iter().find(|asset| {
        let lower = asset.name.to_ascii_lowercase();
        lower.ends_with(".msi") && (lower.contains(&token) || lower.contains(&token_alt))
    })
}

#[cfg(windows)]
fn open_with_shell(target: &str) -> Result<(), String> {
    let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let target_w: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        windows_sys::Win32::UI::Shell::ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target_w.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
        )
    };
    if (result as isize) > 32 {
        Ok(())
    } else {
        Err(format!(
            "Windows ShellExecuteW failed with code {}",
            result as isize
        ))
    }
}

#[cfg(not(windows))]
fn open_with_shell(_target: &str) -> Result<(), String> {
    Err("Launching external links and installers is supported on Windows only".into())
}

pub async fn open_external_url(url: String) -> Result<(), String> {
    let safe_url = validate_external_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || open_with_shell(&safe_url))
        .await
        .map_err(|e| format!("Could not launch URL: {e}"))?
}

#[cfg(windows)]
mod winhttp {
    use super::parse_https_url;
    use windows_sys::Win32::Networking::WinHttp::{
        WinHttpAddRequestHeaders, WinHttpCloseHandle, WinHttpConnect, WinHttpOpen,
        WinHttpOpenRequest, WinHttpQueryDataAvailable, WinHttpQueryHeaders, WinHttpReadData,
        WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetOption, WinHttpSetTimeouts,
        INTERNET_DEFAULT_HTTPS_PORT, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_ADDREQ_FLAG_ADD,
        WINHTTP_FLAG_SECURE, WINHTTP_OPTION_REDIRECT_POLICY,
        WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP, WINHTTP_QUERY_FLAG_NUMBER,
        WINHTTP_QUERY_STATUS_CODE,
    };

    struct Handle(*mut core::ffi::c_void);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    WinHttpCloseHandle(self.0);
                }
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn https_get(url: &str, extra_headers: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
        let (host, path) = parse_https_url(url)?;
        let agent = to_wide(&format!("LitheXPDF/{}", env!("CARGO_PKG_VERSION")));
        let session = Handle(unsafe {
            WinHttpOpen(
                agent.as_ptr(),
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                std::ptr::null(),
                std::ptr::null(),
                0,
            )
        });
        if session.0.is_null() {
            return Err("Could not initialize Windows HTTP session".into());
        }
        unsafe {
            WinHttpSetTimeouts(session.0, 10_000, 10_000, 15_000, 30_000);
        }

        let host_w = to_wide(&host);
        let connect = Handle(unsafe {
            WinHttpConnect(session.0, host_w.as_ptr(), INTERNET_DEFAULT_HTTPS_PORT, 0)
        });
        if connect.0.is_null() {
            return Err(format!("Could not connect to {host}"));
        }

        let verb_w = to_wide("GET");
        let path_w = to_wide(&path);
        let request = Handle(unsafe {
            WinHttpOpenRequest(
                connect.0,
                verb_w.as_ptr(),
                path_w.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                WINHTTP_FLAG_SECURE,
            )
        });
        if request.0.is_null() {
            return Err("Could not create HTTPS request".into());
        }

        let redirect_policy = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
        unsafe {
            WinHttpSetOption(
                request.0,
                WINHTTP_OPTION_REDIRECT_POLICY,
                (&redirect_policy as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
        }

        if !extra_headers.is_empty() {
            let headers_w = to_wide(extra_headers);
            let added = unsafe {
                WinHttpAddRequestHeaders(
                    request.0,
                    headers_w.as_ptr(),
                    u32::MAX,
                    WINHTTP_ADDREQ_FLAG_ADD,
                )
            };
            if added == 0 {
                return Err("Could not set HTTPS request headers".into());
            }
        }

        let sent = unsafe {
            WinHttpSendRequest(request.0, std::ptr::null(), 0, std::ptr::null(), 0, 0, 0)
        };
        if sent == 0 {
            return Err("Could not reach GitHub Releases. Check your internet connection.".into());
        }

        if unsafe { WinHttpReceiveResponse(request.0, std::ptr::null_mut()) } == 0 {
            return Err("Did not receive a valid HTTPS response from GitHub".into());
        }

        let mut status_code: u32 = 0;
        let mut status_size: u32 = std::mem::size_of::<u32>() as u32;
        let queried = unsafe {
            WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                std::ptr::null(),
                (&mut status_code as *mut u32).cast(),
                &mut status_size,
                std::ptr::null_mut(),
            )
        };
        if queried == 0 {
            return Err("Could not read HTTP status code".into());
        }
        if status_code != 200 {
            return Err(format!("GitHub returned HTTP {status_code}"));
        }

        let mut out = Vec::new();
        loop {
            let mut available: u32 = 0;
            if unsafe { WinHttpQueryDataAvailable(request.0, &mut available) } == 0 {
                return Err("Interrupted while reading HTTPS response".into());
            }
            if available == 0 {
                break;
            }
            let chunk_len = (available as usize).min(64 * 1024);
            if out.len().saturating_add(chunk_len) > max_bytes {
                return Err("Downloaded payload exceeded safety size limit".into());
            }
            let start = out.len();
            out.resize(start + chunk_len, 0);
            let mut read_bytes: u32 = 0;
            if unsafe {
                WinHttpReadData(
                    request.0,
                    out[start..].as_mut_ptr().cast(),
                    chunk_len as u32,
                    &mut read_bytes,
                )
            } == 0
            {
                return Err("Failed while downloading response body".into());
            }
            out.truncate(start + read_bytes as usize);
            if read_bytes == 0 {
                break;
            }
        }
        Ok(out)
    }
}

#[cfg(not(windows))]
mod winhttp {
    pub fn https_get(
        _url: &str,
        _extra_headers: &str,
        _max_bytes: usize,
    ) -> Result<Vec<u8>, String> {
        Err("In-app updates are supported on Windows only".into())
    }
}

pub async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let body = winhttp::https_get(
            GITHUB_LATEST_RELEASE_URL,
            "Accept: application/vnd.github+json\r\nX-GitHub-Api-Version: 2022-11-28\r\n",
            MAX_RELEASE_JSON_BYTES,
        )?;
        let release: GitHubRelease = serde_json::from_slice(&body)
            .map_err(|e| format!("Could not parse GitHub release metadata: {e}"))?;
        let current = env!("CARGO_PKG_VERSION").to_string();
        let latest = release
            .tag_name
            .trim()
            .trim_start_matches(['v', 'V'])
            .to_string();
        let arch = current_arch_label().to_string();
        let update_available =
            !release.draft && !release.prerelease && is_newer_version(&current, &latest);
        let asset = select_msi_asset(&release.assets, &arch);
        let (asset_name, asset_download_url) = match asset {
            Some(found) if parse_https_url(&found.browser_download_url).is_ok() => (
                Some(found.name.clone()),
                Some(found.browser_download_url.clone()),
            ),
            _ => (None, None),
        };
        let release_notes = release
            .body
            .unwrap_or_default()
            .chars()
            .take(8_000)
            .collect();
        Ok(UpdateCheckResult {
            current_version: current,
            latest_version: latest,
            update_available,
            release_notes,
            release_url: release.html_url,
            asset_name,
            asset_download_url,
            arch,
        })
    })
    .await
    .map_err(|e| format!("Update check task failed: {e}"))?
}

pub async fn download_and_launch_update(
    download_url: String,
    file_name: String,
) -> Result<String, String> {
    let _ = parse_https_url(&download_url)?;
    let safe_name = sanitize_msi_name(&file_name)?;
    tauri::async_runtime::spawn_blocking(move || {
        let msi_bytes = winhttp::https_get(
            &download_url,
            "Accept: application/octet-stream\r\n",
            MAX_MSI_DOWNLOAD_BYTES,
        )?;
        if msi_bytes.len() < MSI_MAGIC.len() || &msi_bytes[..8] != MSI_MAGIC {
            return Err("Downloaded file is not a valid Windows MSI installer".into());
        }
        let dir: PathBuf = std::env::temp_dir().join("LitheXPDF-Update");
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Could not create temp update folder: {e}"))?;
        let dest = dir.join(&safe_name);
        std::fs::write(&dest, &msi_bytes)
            .map_err(|e| format!("Could not save downloaded installer: {e}"))?;
        let dest_str = dest
            .to_str()
            .ok_or_else(|| "Installer path is not valid UTF-8".to_string())?;
        open_with_shell(dest_str)?;
        Ok(dest_str.to_string())
    })
    .await
    .map_err(|e| format!("Update download task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::{
        is_newer_version, is_trusted_update_host, parse_https_url, sanitize_msi_name,
        select_msi_asset, validate_external_url, GitHubAsset,
    };

    #[test]
    fn compares_semver_versions_accurately() {
        assert!(is_newer_version("0.2.1", "0.2.2"));
        assert!(is_newer_version("0.2.1", "v0.3.0"));
        assert!(is_newer_version("0.2.1", "1.0.0"));
        assert!(!is_newer_version("0.2.1", "0.2.1"));
        assert!(!is_newer_version("0.2.1", "0.2.0"));
        assert!(!is_newer_version("0.2.1", "not-a-version"));
    }

    #[test]
    fn validates_update_hosts_and_installer_names() {
        assert!(is_trusted_update_host("api.github.com"));
        assert!(is_trusted_update_host("objects.githubusercontent.com"));
        assert!(!is_trusted_update_host("evil.example.com"));
        assert!(parse_https_url(
            "https://github.com/FahadiF/LitheXPDF/releases/download/v0.2.2/app.msi"
        )
        .is_ok());
        assert!(parse_https_url("http://github.com/test").is_err());
        assert!(parse_https_url("https://evil.example.com/app.msi").is_err());
        assert_eq!(
            sanitize_msi_name("LitheXPDF_0.2.2_x64_en-US.msi").unwrap(),
            "LitheXPDF_0.2.2_x64_en-US.msi"
        );
        assert!(sanitize_msi_name("setup.exe").is_err());
        assert!(sanitize_msi_name("bad name.msi").is_err());
    }

    #[test]
    fn selects_architecture_matching_msi_asset() {
        let assets = vec![
            GitHubAsset {
                name: "LitheXPDF_0.2.2_x64_en-US.msi".into(),
                browser_download_url: "https://github.com/x64.msi".into(),
            },
            GitHubAsset {
                name: "LitheXPDF_0.2.2_x86_en-US.msi".into(),
                browser_download_url: "https://github.com/x86.msi".into(),
            },
        ];
        assert_eq!(
            select_msi_asset(&assets, "x64").unwrap().name,
            "LitheXPDF_0.2.2_x64_en-US.msi"
        );
        assert_eq!(
            select_msi_asset(&assets, "x86").unwrap().name,
            "LitheXPDF_0.2.2_x86_en-US.msi"
        );
    }

    #[test]
    fn validates_external_urls_strictly() {
        assert!(validate_external_url("https://example.com/docs").is_ok());
        assert!(validate_external_url("mailto:contact@fahadibnefahian.com").is_ok());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/cmd.exe").is_err());
    }
}
