use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

pub const ALGO_DPAPI: &str = "AES-256-GCM+DPAPI";
pub const ALGO_PASSWORD: &str = "AES-256-GCM+Argon2id";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEnvelope {
    pub version: u32,
    pub mode: String, // "dpapi" | "password"
    pub algorithm: String,
    #[serde(default)]
    pub salt: Option<String>,
    #[serde(default)]
    pub wrapped_key: Option<String>,
    pub nonce: String,
    pub ciphertext: String,
}

pub fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("Windows DPAPI CryptProtectData failed".to_string());
    }

    let protected = unsafe {
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let vec = slice.to_vec();
        LocalFree(output.pbData as _);
        vec
    };
    Ok(protected)
}

pub fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 {
        return Err("Windows DPAPI CryptUnprotectData failed".to_string());
    }

    let plain = unsafe {
        let slice = std::slice::from_raw_parts(output.pbData, output.cbData as usize);
        let vec = slice.to_vec();
        LocalFree(output.pbData as _);
        vec
    };
    Ok(plain)
}

pub fn derive_password_key(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let params = Params::new(19 * 1024, 2, 1, Some(32))
        .map_err(|e| format!("Argon2 params error: {e}"))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|e| format!("Argon2 derivation failed: {e}"))?;
    Ok(out)
}

pub fn encrypt_aes_gcm(key: &[u8; 32], plaintext: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext)
        .map_err(|_| "AES-256-GCM encryption failed".to_string())?;
    Ok((nonce_bytes.to_vec(), ciphertext))
}

pub fn decrypt_aes_gcm(key: &[u8; 32], nonce_bytes: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    if nonce_bytes.len() != 12 {
        return Err("Invalid AES-GCM nonce length".to_string());
    }
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key));
    let nonce = Nonce::from_slice(nonce_bytes);
    cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| "Decryption failed: invalid key or corrupted vault".to_string())
}

pub fn seal_dpapi(plaintext: &[u8]) -> Result<(VaultEnvelope, [u8; 32], String), String> {
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    let wrapped = dpapi_protect(&key)?;
    let wrapped_b64 = B64.encode(&wrapped);
    let (nonce, ct) = encrypt_aes_gcm(&key, plaintext)?;
    let env = VaultEnvelope {
        version: 1,
        mode: "dpapi".to_string(),
        algorithm: ALGO_DPAPI.to_string(),
        salt: None,
        wrapped_key: Some(wrapped_b64.clone()),
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ct),
    };
    Ok((env, key, wrapped_b64))
}

pub fn open_dpapi(env: &VaultEnvelope) -> Result<(Vec<u8>, [u8; 32], String), String> {
    let wrapped_b64 = env
        .wrapped_key
        .as_ref()
        .ok_or_else(|| "Missing DPAPI wrapped key".to_string())?;
    let wrapped = B64
        .decode(wrapped_b64)
        .map_err(|_| "Invalid base64 wrapped key".to_string())?;
    let key_vec = dpapi_unprotect(&wrapped)?;
    if key_vec.len() != 32 {
        return Err("Invalid unwrapped key length".to_string());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&key_vec);
    let nonce = B64
        .decode(&env.nonce)
        .map_err(|_| "Invalid base64 nonce".to_string())?;
    let ct = B64
        .decode(&env.ciphertext)
        .map_err(|_| "Invalid base64 ciphertext".to_string())?;
    let plain = decrypt_aes_gcm(&key, &nonce, &ct)?;
    Ok((plain, key, wrapped_b64.clone()))
}

pub fn seal_password(plaintext: &[u8], password: &str) -> Result<(VaultEnvelope, [u8; 32], String), String> {
    if password.is_empty() {
        return Err("Password cannot be empty".to_string());
    }
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let key = derive_password_key(password, &salt)?;
    let salt_b64 = B64.encode(salt);
    let (nonce, ct) = encrypt_aes_gcm(&key, plaintext)?;
    let env = VaultEnvelope {
        version: 1,
        mode: "password".to_string(),
        algorithm: ALGO_PASSWORD.to_string(),
        salt: Some(salt_b64.clone()),
        wrapped_key: None,
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ct),
    };
    Ok((env, key, salt_b64))
}

pub fn open_password(env: &VaultEnvelope, password: &str) -> Result<(Vec<u8>, [u8; 32], String), String> {
    let salt_b64 = env
        .salt
        .as_ref()
        .ok_or_else(|| "Missing Argon2 salt".to_string())?;
    let salt = B64
        .decode(salt_b64)
        .map_err(|_| "Invalid base64 salt".to_string())?;
    let key = derive_password_key(password, &salt)?;
    let nonce = B64
        .decode(&env.nonce)
        .map_err(|_| "Invalid base64 nonce".to_string())?;
    let ct = B64
        .decode(&env.ciphertext)
        .map_err(|_| "Invalid base64 ciphertext".to_string())?;
    let plain = decrypt_aes_gcm(&key, &nonce, &ct)?;
    Ok((plain, key, salt_b64.clone()))
}

pub fn seal_with_cached_key(
    plaintext: &[u8],
    has_password: bool,
    key: &[u8; 32],
    salt_b64: Option<String>,
    wrapped_key_b64: Option<String>,
) -> Result<VaultEnvelope, String> {
    let (nonce, ct) = encrypt_aes_gcm(key, plaintext)?;
    Ok(VaultEnvelope {
        version: 1,
        mode: if has_password { "password" } else { "dpapi" }.to_string(),
        algorithm: if has_password { ALGO_PASSWORD } else { ALGO_DPAPI }.to_string(),
        salt: if has_password { salt_b64 } else { None },
        wrapped_key: if has_password { None } else { wrapped_key_b64 },
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ct),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_gcm_roundtrip_and_tamper_detection() {
        let mut key = [0u8; 32];
        OsRng.fill_bytes(&mut key);
        let msg = b"secret_.ROBLOSECURITY_cookie_value";
        let (nonce, mut ct) = encrypt_aes_gcm(&key, msg).expect("encrypt");
        let dec = decrypt_aes_gcm(&key, &nonce, &ct).expect("decrypt");
        assert_eq!(dec, msg);

        ct[0] ^= 0xFF;
        assert!(decrypt_aes_gcm(&key, &nonce, &ct).is_err());
    }

    #[test]
    fn password_vault_roundtrip_and_wrong_password_rejection() {
        let secret = br#"[{"id":"1","cookie":"_|WARNING:-DO-NOT-SHARE-THIS"}]"#;
        let (env, _key, _salt) = seal_password(secret, "frieren-aureole-42").expect("seal");
        assert_eq!(env.mode, "password");
        assert_eq!(env.algorithm, ALGO_PASSWORD);

        let (plain, _, _) = open_password(&env, "frieren-aureole-42").expect("open valid");
        assert_eq!(plain, secret);

        let bad = open_password(&env, "wrong-password");
        assert!(bad.is_err(), "wrong password must be rejected");
    }

    #[test]
    fn dpapi_vault_roundtrip_on_windows() {
        let secret = b"blue-moon-weed-secret-payload";
        let (env, _key, _wrapped) = seal_dpapi(secret).expect("seal dpapi");
        assert_eq!(env.mode, "dpapi");
        assert_eq!(env.algorithm, ALGO_DPAPI);

        let (plain, _, _) = open_dpapi(&env).expect("open dpapi");
        assert_eq!(plain, secret);
    }
}
