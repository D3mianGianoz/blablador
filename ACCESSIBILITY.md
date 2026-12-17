# Accessibility

Blablador provides model catalog support and adapters for Pi and OpenCode, plus the documentation
in this repository. We want the docs and adapter behavior to work for people who use keyboards,
screen readers, and other assistive technology.

## Scope

- This repository's documentation, including the root README, package READMEs, and contributor
  guides.
- Model data, tool results, and messages that `blablador-core`, `pi-blablador`, and
  `opencode-blablador` hand to their host applications.

The Pi and OpenCode interfaces own their own model pickers, prompts, and terminal rendering. Report
barriers in those interfaces to the matching host project.

## Priorities

- Keep Markdown headings in logical order, use real lists, and write descriptive link text.
- Do not rely on color or images alone to convey meaning.
- When changing host-facing messages, make them plain text and explain what failed and what to do
  next where that is known.

## Known limitations

- No formal accessibility audit or conformance claim exists for this project.
- Keyboard navigation, focus order, and screen-reader announcements depend on Pi and OpenCode.
- The documentation is plain Markdown; there is no standalone web interface to test.

## Reporting an accessibility issue

Open a [bug report](https://github.com/D3mianGianoz/blablador/issues/new?template=bug.yml) and
mention accessibility in the description. Include:

- what you were trying to do and what got in the way,
- the package and version, plus the host app and version,
- your operating system, terminal, and assistive technology with version if you use one,
- steps to reproduce and a workaround if you found one.

Screenshots or recordings are optional, and you do not need to disclose a disability. Reports are
handled on a best-effort basis.
