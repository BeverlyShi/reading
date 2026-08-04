//! 一致性测试（BEV-378 A1）：`fts-tokenize` bin 的逐行输出必须与固定输入的 golden
//! 输出完全一致。作用是在 jieba-rs 版本升级导致分词结果变化时把偏差炸出来——评测侧
//! 靠这个 bin 保证查询词分词口径与产品建索引/检索一致，一旦漂移评测数字就失去意义。
//!
//! 覆盖：纯中文、纯英文、中英混排、含标点、含数字与单位（"ng/mL"）、含书名号。

use std::io::Write;
use std::process::{Command, Stdio};

const INPUTS: &[&str] = &[
    "人工智能的CUDA生态",
    "hello world",
    "人工智能 and CUDA 混排",
    "含标点，逗号、顿号；分号！",
    "20 ng/mL 的剂量",
    "《红楼梦》第五回",
];

const GOLDEN: &[&str] = &[
    "人工 智能 人工智能 的 cuda 生态",
    "hello world",
    "人工 智能 人工智能 and cuda 混排",
    "含 标点 ， 逗号 、 顿号 ； 分 号 ！",
    "20 ng / ml 的 剂量",
    "《 红楼 红楼梦 》 第五 五回 第五回",
];

#[test]
fn fts_tokenize_bin_matches_golden() {
    let exe = env!("CARGO_BIN_EXE_fts-tokenize");
    let mut child = Command::new(exe)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("启动 fts-tokenize 失败");

    {
        let stdin = child.stdin.as_mut().expect("拿不到 fts-tokenize 的 stdin");
        for line in INPUTS {
            writeln!(stdin, "{line}").expect("写 fts-tokenize stdin 失败");
        }
    }

    let output = child.wait_with_output().expect("等待 fts-tokenize 退出失败");
    assert!(output.status.success(), "fts-tokenize 非正常退出：{output:?}");

    let got: Vec<&str> = std::str::from_utf8(&output.stdout)
        .expect("fts-tokenize 输出不是合法 UTF-8")
        .lines()
        .collect();
    assert_eq!(got, GOLDEN, "fts-tokenize 输出与 golden 不一致（jieba 版本变动？）");
}
