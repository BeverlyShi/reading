//! 界面语言（Rust 侧）：前端启动定下语言、以及每次切换后调 `set_ui_language` 同步过来，
//! 返回给前端显示的报错 / 提示用 `tr!` 按当前语言二选一。规范见 docs/architecture/design-spec.md §8。
//!
//! 只翻界面：写进文件 / 数据库 / git 历史的字符串、给 LLM 或 MCP 的内容、匹配中文内容的规则都不走 `tr!`。

use std::sync::atomic::{AtomicBool, Ordering};

/// false = 中文（默认，前端同步之前也按中文）
static UI_LANG_EN: AtomicBool = AtomicBool::new(false);

pub fn is_en() -> bool {
    #[cfg(test)]
    if let Some(en) = tests::OVERRIDE.with(|o| o.get()) {
        return en;
    }
    UI_LANG_EN.load(Ordering::Relaxed)
}

fn lang_is_en(lang: &str) -> bool {
    lang == "en"
}

/// 前端同步界面语言："en" → 英文，其余一律中文
#[tauri::command]
pub fn set_ui_language(lang: String) {
    UI_LANG_EN.store(lang_is_en(&lang), Ordering::Relaxed);
}

/// 按界面语言选格式串再 `format!`：`tr!("读取 {path} 失败: {e}", "Failed to read {path}: {e}")`。
/// 两种格式串用同一组参数（支持 `{e}` 这类内联捕获与位置参数，不支持 `name = expr` 具名参数）。
macro_rules! tr {
    ($zh:literal, $en:literal $(, $args:expr)* $(,)?) => {
        if $crate::ui_lang::is_en() {
            format!($en $(, $args)*)
        } else {
            format!($zh $(, $args)*)
        }
    };
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::Cell;

    // 用例里切语言只动本线程，不碰全局：其它用例（并行跑）断言的中文报错不受影响。
    // 别的模块要测英文报错：`crate::ui_lang::tests::OVERRIDE.with(|o| o.set(Some(true)))`，收尾设回 None
    thread_local! {
        pub(crate) static OVERRIDE: Cell<Option<bool>> = const { Cell::new(None) };
    }

    #[test]
    fn only_en_switches_to_english() {
        assert!(lang_is_en("en"));
        assert!(!lang_is_en("zh"));
        assert!(!lang_is_en("fr"), "不认识的语言按中文");
        assert!(!lang_is_en(""));
    }

    #[test]
    fn tr_follows_ui_language() {
        let e = "boom";
        let n = 3;

        OVERRIDE.with(|o| o.set(Some(false)));
        assert_eq!(tr!("第 {} 条失败：{e}", "Statement {} failed: {e}", n), "第 3 条失败：boom");

        OVERRIDE.with(|o| o.set(Some(true)));
        assert_eq!(tr!("第 {} 条失败：{e}", "Statement {} failed: {e}", n), "Statement 3 failed: boom");
        assert_eq!(tr!("没有参数", "No args"), "No args");

        OVERRIDE.with(|o| o.set(None));
    }
}
