//! 向量存储原语：float32 ↔ 小端 BLOB 编解码 + cosine 相似度。
//!
//! embedding 在 SQLite 中以小端（little-endian）float32 数组直接存为 BLOB，
//! 禁止 JSON。序列化只在 Rust 做一次，前端只传原始 number[]。

/// 将 f32 向量编码为小端 BLOB。
pub fn f32_to_blob(vec: &[f32]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    buf
}

/// 将小端 BLOB 解码回 f32 向量。
///
/// 校验长度必须是 4 的整数倍，且元素数等于 `expected_dim`，否则返回 `Err`
/// （防御换模型 / 脏数据，绝不 panic）。
///
/// 读路径在 BEV-41（语义检索）落地，本 issue 仅交付原语 + 单测。
#[allow(dead_code)]
pub fn blob_to_f32(blob: &[u8], expected_dim: usize) -> Result<Vec<f32>, String> {
    if blob.len() % 4 != 0 {
        return Err(format!(
            "embedding BLOB 长度 {} 不是 4 的整数倍",
            blob.len()
        ));
    }
    let n = blob.len() / 4;
    if n != expected_dim {
        return Err(format!(
            "embedding 维度不符：BLOB 含 {n} 维，期望 {expected_dim} 维"
        ));
    }
    let vec = blob
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    Ok(vec)
}

/// 校验向量实际长度与声明维度一致，不符返回 `Err`（拒绝脏向量入库）。
pub fn check_dim(actual_len: usize, declared_dim: i64) -> Result<(), String> {
    if actual_len as i64 != declared_dim {
        return Err(format!(
            "向量维度不符：实际 {actual_len} 维，声明 dim={declared_dim}"
        ));
    }
    Ok(())
}

/// 计算两个等长向量的 cosine 相似度。
///
/// 任一向量模长为 0 时返回 `0.0`（而非 NaN）。长度不等返回 `0.0`。
///
/// top-k 检索编排在 BEV-41 落地，本 issue 仅交付原语 + 单测。
#[allow(dead_code)]
pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut norm_a = 0.0f32;
    let mut norm_b = 0.0f32;
    for i in 0..a.len() {
        dot += a[i] * b[i];
        norm_a += a[i] * a[i];
        norm_b += b[i] * b[i];
    }
    if norm_a == 0.0 || norm_b == 0.0 {
        return 0.0;
    }
    dot / (norm_a.sqrt() * norm_b.sqrt())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_preserves_values() {
        let v = vec![0.0f32, 1.5, -2.25, 3.125, f32::MIN, f32::MAX];
        let blob = f32_to_blob(&v);
        assert_eq!(blob.len(), v.len() * 4);
        let back = blob_to_f32(&blob, v.len()).unwrap();
        assert_eq!(v, back);
    }

    #[test]
    fn blob_is_little_endian() {
        // 1.0f32 小端字节为 00 00 80 3F
        let blob = f32_to_blob(&[1.0]);
        assert_eq!(blob, vec![0x00, 0x00, 0x80, 0x3F]);
    }

    #[test]
    fn blob_to_f32_rejects_misaligned_length() {
        let bad = vec![0u8, 1, 2]; // 3 字节，非 4 倍数
        assert!(blob_to_f32(&bad, 1).is_err());
    }

    #[test]
    fn blob_to_f32_rejects_wrong_dim() {
        let blob = f32_to_blob(&[1.0, 2.0]); // 2 维
        assert!(blob_to_f32(&blob, 1024).is_err());
    }

    #[test]
    fn check_dim_accepts_match_rejects_mismatch() {
        assert!(check_dim(1024, 1024).is_ok());
        assert!(check_dim(3, 3).is_ok());
        assert!(check_dim(2, 1024).is_err());
        assert!(check_dim(0, 1).is_err());
    }

    #[test]
    fn cosine_identical_vectors_is_one() {
        let a = vec![1.0f32, 2.0, 3.0];
        let sim = cosine_similarity(&a, &a);
        assert!((sim - 1.0).abs() < 1e-6);
    }

    #[test]
    fn cosine_orthogonal_is_zero() {
        let a = vec![1.0f32, 0.0];
        let b = vec![0.0f32, 1.0];
        assert!(cosine_similarity(&a, &b).abs() < 1e-6);
    }

    #[test]
    fn cosine_opposite_is_minus_one() {
        let a = vec![1.0f32, 2.0];
        let b = vec![-1.0f32, -2.0];
        assert!((cosine_similarity(&a, &b) + 1.0).abs() < 1e-6);
    }

    #[test]
    fn cosine_zero_vector_returns_zero() {
        let a = vec![0.0f32, 0.0, 0.0];
        let b = vec![1.0f32, 2.0, 3.0];
        assert_eq!(cosine_similarity(&a, &b), 0.0);
        assert_eq!(cosine_similarity(&b, &a), 0.0);
    }

    #[test]
    fn cosine_length_mismatch_returns_zero() {
        let a = vec![1.0f32, 2.0];
        let b = vec![1.0f32, 2.0, 3.0];
        assert_eq!(cosine_similarity(&a, &b), 0.0);
    }
}
