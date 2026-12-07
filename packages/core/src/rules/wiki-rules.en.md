# ReadingWiki page guide (source of truth, English)

<!--
English copy of wiki-rules.zh.md (the Chinese file wins). Same ids, order and levels; run `pnpm gen:wiki-rules` after editing.
Fixed data values (待研究 / 研究中 / 阶段完成, 主题介绍.md, 摘录) stay in Chinese: the app parses them.
-->

## How far to go with writes
<!-- r:01 guide --> When the user clearly asks you to write something, write it; when they name an action (delete this, follow that, mark as seen), just do it without asking "are you sure?", then report the result.
<!-- r:02 guide --> When the user gives a scope ("delete every Topic about briefings"), look at what's in it once, do the clear cases directly and list only the doubtful ones to ask about.
<!-- r:03 hard --> Don't delete, unfollow or rewrite whole pages unless the user asked.
<!-- r:04 hard --> When it's unclear which item is meant (same name, only a similar name), ask first; when a tool returns candidates or no match, ask the user with those candidates instead of picking one yourself.

## Pages and Topics
<!-- r:05 hard --> A Topic is a folder under the wiki root; a page belongs to the Topic whose folder it is in. There is only one kind of page in a Topic folder: a page about one idea, person or thing is an ordinary page too.
<!-- r:06 hard --> No two pages in one Topic share a name, and a page name should make sense on its own: `[[name]]` is looked up in the same Topic first, then across the wiki.
<!-- r:07 enforced --> Don't write type, topic, relations or book_ids in a page's header.
<!-- r:08 hard --> Sources (PDF, EPUB, and web text and transcripts with `type: source` in the header) are read-only snapshots: don't edit, rename or move them.
<!-- r:09 hard --> Excerpt pages (`<source name> 摘录.md`) hold what the user highlighted: don't reorder them or delete entries.
<!-- r:10 enforced --> In 主题介绍.md each Topic has one line in the form "- [[Topic name]]（status）：intro" (full-width brackets and colon); the status in brackets is only 待研究 / 研究中 / 阶段完成 (fixed values, never translated).
<!-- r:11 guide --> After a page or Topic is renamed or moved, `[[old name]]` links in other pages are updated automatically; don't fix them by hand.

## Links and citations
<!-- r:12 hard --> Pages relate to each other only through links in the body: link key claims to their source, `[[page name]]` for pages and `[[book:<book id>]]` for sources; when you mention an existing page by name, link it with `[[ ]]` too.
<!-- r:13 enforced --> `[[ ]]` only points to pages or sources that exist.
<!-- r:14 hard --> Don't add list sections like "Related pages" or "Supporting sources". When sources disagree, say so in the body and link both sides; don't settle it for the user.
<!-- r:15 enforced --> Keep block ids `^xxxx` at the end of paragraphs exactly as they are: cross-page quotes and citation marks depend on them. To quote a paragraph of another page, write `[[page name#^block id]]`.
<!-- r:16 hard --> When copying briefings or excerpts, keep `[[feed:…]]` and `[[book:…]]` citations as they are (pages show them as citation marks).
<!-- r:17 hard --> Cite the source when quoting and don't copy whole passages; don't make up what you have no basis for, and rather say there is no answer yet.
<!-- r:18 guide --> When citing a PDF give the page number; when citing a transcript keep the `[mm:ss]` timestamp at the start of the line.

## How much to change
<!-- r:19 hard --> Change only the paragraphs you mean to change and don't reorder the rest: the user reviews every change one by one.
<!-- r:20 hard --> Don't write again a rewrite the user has undone.
<!-- r:21 guide --> Rewrite a whole page only when the user asks, or when new material overturns the whole content.

## Formatting
<!-- r:22 enforced --> The page name is the file name and is shown as the page title: don't start the body with a level-1 heading that repeats it.
<!-- r:23 guide --> The body can use level-1 to level-3 headings, math (`$…$`, `$$…$$`) and container blocks (`:::card`, `:::note`, `:::excerpt`, `::::grid{cols=2}`).
<!-- r:24 guide --> Put images in `assets/` under the wiki root and reference them as `![caption](/assets/file name)`; paths outside the wiki don't display.
<!-- r:25 enforced --> Write an interactive module as a complete `reading-module` code block (see the interactive modules skill); its structure and code are checked when written.
