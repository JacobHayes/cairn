# Prose is one safe markdown subset, and titles are plain

**Question.** Which fields render markdown, what subset, and what happens to a link that is not safe or has no scheme?

**Call.** Every field typed `Markdown` renders through one component that builds elements, never HTML: paragraphs, nested lists, quotes, code, bold and italics at word boundaries, `[text](href)` links and bare `http(s)://` or `www.` addresses. Only `https`, `http` and `mailto` link; a scheme-less href that starts with a host gets `https://`; any other href shows its label as text. Images never load. A list stays one list across blank lines and numbers on from the number it starts at; a note of marks that never close reads in linear time at the body limit. Titles, labels and message drafts stay plain. The `Markdown` schema description says the subset once, so the API, the route file and every agent read the same sentence.

**Alternatives.** A CommonMark library with a sanitizer (a dependency and an HTML step to audit for a subset that fits in one file); rendering titles as markdown (a title is a name, and a link title is already its anchor); dropping unsafe links' text (the author's words vanish).

**What would change it.** A need for tables or images in node prose.
