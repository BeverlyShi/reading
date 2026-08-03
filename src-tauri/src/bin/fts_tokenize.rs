//! fts-tokenize —— BEV-378 A1：把产品侧 FTS 分词器（jieba `cut_for_search`）暴露给
//! 评测（Node 进程无等价 jieba 实现，用近似实现会引入无声偏差）。
//!
//! 逐行读 stdin，对每行调 `fts::fts_tokenize`（与产品建索引/查询同一份实现，见
//! lib.rs `search_chunks_fts`），逐行写 stdout——行数与顺序都与输入一一对应。

use std::io::{self, BufRead, Write};

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();
    for line in stdin.lock().lines() {
        let line = line.expect("读取 stdin 失败");
        let tokens = reading_sby_lib::fts::fts_tokenize(&line);
        writeln!(out, "{tokens}").expect("写 stdout 失败");
    }
}
