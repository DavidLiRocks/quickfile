# QuickFile design principles and decisions

People open QuickFile to read and edit documents. They should be able
to find a command when they need it and keep their attention on the page when
they don't.

When two designs seem equally reasonable, ask **what is the user trying to do,
and what would a poor choice cost them?** Changing a blue icon to gray can
remove a distraction or hide the only visible clue that a mode is on. The
difference is what the color tells the reader.

## How to weigh trade-offs

When goals conflict, prioritize **safety, readability, efficiency, consistency,
and visual polish**, in that order. First rule out designs that invite mistakes,
make the document hard to read, or prevent people from completing the task.
That includes people using a keyboard or assistive technology.

Use these principles across releases to design and review changes. Feature
specifications and tests define the expected behavior. Exact colors, dimensions,
and corner radii belong in the [theme](../src/settings/theme.css) and component
styles.

## Eight questions for design decisions

### 1. What would the reader lose if we removed this cue?

Before adding a label, divider, or accent color, check what the layout, wording,
and controls already communicate. If they tell the whole story, leave the space
for the document.

For example, the **Pinned** heading already explains why those files
appear together. A permanent pin on every row gives readers one more shape to
scan without telling them anything new. They should still be able to find
**Unpin** when they interact with a file.

The reverse matters too: if two files look identical, show just enough of
their [paths to tell them apart](#d-005-show-enough-of-the-path-to-identify-the-file).

### 2. Is this worth interrupting someone for?

Place feedback next to the object it describes. The filename is where readers
can tell **which document** has unsaved changes. Show **Saved** there briefly
after a successful save. Keep [version history](../tests/product-editing/document-history.spec.ts)
out of the title bar until there's an earlier version to inspect.

Give a message prominence according to **whether the user needs to act now**.
A dialog after every save would repeatedly pull attention away from the text.
If a save fails, make clear which changes remain unsaved and keep the recovery
options within reach.

### 3. Without the blue icon, can users predict what happens next?

By default, toolbar icons turn blue to indicate active features and current
selections. Before making an exception, compare the two states. **Could they
look identical now but behave differently a moment later?**

| Control | What the user needs to know | Decision |
| --- | --- | --- |
| Wrap Lines | All the lines are short. Will a long line wrap? | Use blue when on. Short lines give no clue. |
| Outline pin | Will the outline stay open after I choose a heading? | Use blue when pinned. A temporary outline is visible too. |
| Source, Split view, Preview | Which of these views am I in? | Mark the current view in blue so users can see their selection where they switch views. |
| Title bar sidebar toggle | Is the sidebar open? | Keep the icon neutral. The sidebar itself answers the question. See [D-001](#d-001-keep-the-title-bar-sidebar-toggle-neutral). |

Active state, pointer hover, and keyboard focus answer different questions.
Removing the active color must preserve interaction feedback, visible focus,
and the state exposed to assistive technology. Never rely on color alone to
communicate an important state.

### 4. Can readers find the line they were just reading?

Preserve the reading position and line breaks where possible. When someone
[pins the outline](#d-006-reserve-space-only-when-the-reader-pins-the-outline)
in Markdown, use the left margin first. If the outline still needs room, shift the text sideways.
Narrow the text column and reflow its lines only as a last resort. An
off-center page costs less than making readers search for their paragraph.

**QuickFile typesets Markdown for reading. In HTML, the author defines the page
layout.** [Preserve the full HTML viewport](#d-010-preserve-the-full-html-viewport)
until the reader explicitly opens a column beside the page.

Use visual effects only where QuickFile controls the layout. Markdown, plain
text, and code can [fade beneath the toolbars](../tests/product-editing/titlebar.spec.ts)
as they scroll, provided the first line starts clear of the fade. HTML and PDF
pages define their own layout. Keep the toolbars outside their content area
so a page header or control can't disappear underneath.

To review a layout, start halfway through a document. Open and close a panel,
then narrow and widen the window. Screenshots of the first page alone won't
tell you whether readers lose their place.

### 5. Does this command need to be visible all the time?

Start with what the command acts on. People need a predictable place to switch
files. **Fit Page** is useful only when reading a PDF. **Close File** belongs
next to the file in the sidebar. Infrequent actions can
live in a menu if people know where to look and can reach them without hovering
with a mouse.

Decide [which toolbar owns the command](#d-003-group-commands-by-what-they-act-on)
before deciding how often to show it. When space runs short, move unrelated
commands out of the way first, then [protect direct access to primary tools](#d-004-keep-primary-tools-in-reach-in-narrow-windows).
Never hide the only way to exit the current mode just to keep a row of buttons tidy.

### 6. Did the user choose this layout, or did the window run out of room?

Keep the user's preferred layout separate from what currently fits. Dragging
the divider sets the preferred width of the sidebar. **Split view** may
need to narrow the list temporarily. When the user returns to **Preview** and
there's room again, restore the width they chose.

Try a round trip: enter and exit [Focus Mode while in fullscreen](#d-002-separate-native-fullscreen-from-focus-mode),
or shrink and enlarge the window.
What should return to its original state if the user changed nothing? If they
made a deliberate choice along the way, which preference should the app keep?

### 7. Which kind of consistency makes the next action predictable?

Keep the meaning, relative position, and feedback of shared actions consistent.
Markdown and HTML both offer **Source**, **Split view**, and **Preview**.
Keeping them in the same order lets people carry familiar habits from one file
to the next. Only [offer views that serve distinct tasks](#d-007-offer-views-only-when-they-serve-distinct-tasks).
PDFs have no equivalent source editing task, so there's no reason to leave
empty spaces or disabled buttons just to match the other toolbars.

For visual consistency, preserve relationships rather than identical numbers.
Scale corner radii with button size. In a menu, the highlighted row and the
panel should follow the same curve with an even gap between them. To keep
their corners concentric, [add the panel padding and border width](../src/settings/theme.css)
to the row's radius. Check the first and last rows on hover, where uneven
spacing is easiest to spot.

For a visual exception, explain what confusion or distraction it removes and
why neighboring controls should stay as they are.

### 8. Will the action affect exactly what the user expects?

Before someone overwrites, deletes, shares, or hands content to another app,
make clear **what the action affects, how much of it, and what happens next**.
A precise label may be enough. If a misunderstanding could cause harm that's
hard to undo, keep the confirmation step.

For example, someone who starts [sharing a file](specs/0.4.2/release-notes.md#english)
from a text selection may expect to share only the selected words. If the
destination receives the entire saved file, say so before the handoff. Don't
report “Sent” when QuickFile has only passed the attachment to another app.

## Reviewing changes and maintaining this guide

Pick the hardest trade-off in the change and explain it through one concrete
scenario. **What did we choose, what did we give up, and how did we check that
the cost was acceptable?** There's no need to answer all eight questions.
For state changes, compare what users see before and after the transition.
For automatic behavior, check what happens when the user intervenes.

Record a decision below only when it's likely to spark repeated debate, get
reversed by accident, or require an exception to a shared rule. Use the next
`D-###` identifier. Explain the decision, rationale, scope, and when to revisit
it. Link to the relevant specification or test. If a later decision replaces
an earlier one, keep the original rationale and link to the new entry.

## Decision records

### D-001: Keep the title bar sidebar toggle neutral

**Decision.** The sidebar toggle on the left of the macOS title bar uses
the toolbar's neutral icon color whether the sidebar is open or closed. Keep
hover feedback, visible keyboard focus, and `aria-expanded`.

**Rationale.** The only state this button needs to convey is whether the
sidebar is open. The sidebar itself answers that question. A persistent blue
icon would draw attention to a layout choice that needs no further action.

**Scope.** This exception applies only to the sidebar toggle in the title
bar. In particular, keep the outline pin blue when pinned. Seeing the outline
doesn't tell readers whether it will stay open.

**When to revisit.** If the sidebar gains a temporary preview, auto-hide,
or a pin, two identical layouts could behave differently. Reconsider which
state the control needs to communicate.

**Verification.** The [title bar tests](../tests/product-editing/titlebar.spec.ts)
cover both sidebar states in light and dark themes. The
[Wrap Lines tests](../tests/product-editing/toolbar.spec.ts) check that the
default blue active state still applies to that control.

### D-002: Separate native fullscreen from Focus Mode

**Decision.** The green macOS window button preserves the workspace layout.
Control-Command-F and Fn-F toggle Focus Mode, just like the toolbar button
and View menu. Focus Mode temporarily simplifies the workspace for reading.
On exit, restore the previous layout and undo only the window changes that
Focus Mode made.

**Rationale.** Someone editing Markdown side by side may want more room for
both panes. Hiding the editor when they click the green window button would
take away the very thing they wanted room for.

**Scope.** Entering Focus Mode in an already fullscreen window must leave
that window fullscreen on return. If the user explicitly leaves native
fullscreen in the meantime, respect that choice.

**When to revisit.** If Focus Mode can open a separate reading window,
decide which window owns the reading position and which one to restore.

**Verification.** Check the [workspace round trip](../tests/product-editing/floating-outline.spec.ts)
with Split view, the sidebar, and a pinned outline, including an
[explicit system fullscreen exit](../tests/system/fullscreen-coordinator.test.ts).

### D-003: Group commands by what they act on

**Decision.** Put file navigation, identity, version history, and sharing in
the title bar. Put view selection, editing, formatting, search within the
document, and reading controls in the document toolbar.

**Rationale.** **Share with** and **Copy** both move information out of
QuickFile, but they make different promises. Sharing a file sends the saved
attachment to another app. Copying Markdown can use the current draft,
including unsaved edits, in a format the user chooses.

**Scope.** This rule places commands that deserve a toolbar entry. It doesn't
require a button for every file or editing command. A path action can live
in the filename's context menu.

**When to revisit.** If one command can act on a saved file, a draft, or a
selection, make the target explicit before choosing where to put it.

**Verification.** Compare the [two toolbars across file types](../tests/product-editing/titlebar.spec.ts)
and [copy an unsaved edit in each Markdown view](../tests/product-editing/toolbar.spec.ts).

### D-004: Keep primary tools in reach in narrow windows

**Decision.** Once the toolbar contains only tools relevant to the current
task, keep its primary controls in their usual groups. Temporarily narrow
the sidebar before moving those controls into a **More Tools** menu.
Restore the preferred list width when space allows.

**Rationale.** A narrower list may shorten some filenames. An overflow menu
would change where readers look for a familiar command and add a step every
time they use it. For repeated editing and page navigation, that cost adds up.

**Scope.** Reserve room for the Markdown editing tools and PDF controls,
including page numbers that grow as the reader advances. New commands still
have to earn a place in the row.

**When to revisit.** If keeping a tool visible would make files impossible
to distinguish or the document hard to read, reconsider which tools belong
in the primary group before taking more space from either pane.

**Verification.** [Narrow-window tests](../tests/product-editing/titlebar.spec.ts)
start with a wide sidebar, switch Markdown views, and exercise a PDF
with a four-digit page count. Check both tool visibility and the saved width.

### D-005: Show enough of the path to identify the file

**Decision.** In the title bar, emphasize the filename and normally show its
parent folder. If two open files would have the same label, include just
enough additional folders to distinguish them.

**Rationale.** `…/docs/report.md` is easy to scan until a second project
opens its own `docs/report.md`. Now `…/alpha/docs/report.md` and
`…/beta/docs/report.md` prevent a costly mix-up. Showing every folder above
the project would add length without helping the reader choose.

**Scope.** If space runs out, drop whole folders before truncating the
filename. Keep the full path available through the tooltip, accessible name,
and **Copy File Path**, even when the visible labels can no longer differ.

**When to revisit.** If readers routinely work with same-named files in
windows too narrow to show the distinguishing folder, consider a persistent
project cue instead of relying on the tooltip.

**Verification.** Check [same-named files as the title shrinks and grows](../tests/product-editing/experience.spec.ts)
and [copy the full path from a shortened title](../tests/product-editing/titlebar.spec.ts).

### D-006: Reserve space only when the reader pins the outline

**Decision.** Let readers inspect the outline without moving the document.
Choosing a heading dismisses the temporary outline. Pinning keeps the same
list open beside the document, with the same hierarchy, spacing, and current
heading. Unpinning releases the space.

**Rationale.** A quick jump to one chapter shouldn't reflow the paragraph
under the pointer. Someone comparing several chapters, on the other hand,
benefits from a stable list that stays open between jumps.

**Scope.** This applies to the Markdown and PDF outline rails. Temporary
access must work with keyboard and touch as well as hover. Use QuickFile's
own Markdown margins before narrowing text. HTML uses a
[toolbar toggle and a dedicated column](#d-010-preserve-the-full-html-viewport).

**When to revisit.** If the outline gains tasks that span several interactions,
such as selecting multiple headings, reconsider which actions should dismiss it.

**Verification.** Check [temporary navigation, pinning, and dismissal](../tests/product-editing/floating-outline.spec.ts)
and compare [row spacing and indentation before and after pinning](../tests/product-editing/titlebar.spec.ts).

### D-007: Offer views only when they serve distinct tasks

**Decision.** Offer **Source**, **Split view**, and **Preview** for Markdown
and HTML. Open plain text and code in a single editor. Give PDFs page
navigation and zoom controls.

**Rationale.** Seeing a rendered table alongside its markup helps an author
check the result of an edit. Showing the same plain text twice would cost
space and force readers to choose between panes with no clear benefit.

**Scope.** For a new format, ask what a second representation would let
readers see or verify. Offer a split view only if comparing the two side by
side also serves a purpose.

**When to revisit.** If a format gains a distinct rendered representation,
such as a diagram generated from source, reassess that format without
adding another mode to every text file.

**Verification.** Check [which views open and survive a reload](../tests/product-editing/experience.spec.ts)
and [how PDF controls follow the active document](../tests/product-editing/toolbar.spec.ts).

### D-008: Honor familiar platform gestures

**Decision.** When an operating system already defines a familiar gesture,
let that gesture keep its platform meaning. Do not replace it with an
application-specific action just because the application uses custom chrome.
For example, double-clicking the macOS title bar keeps the system window
behavior instead of toggling a QuickFile-specific compact width.

**Rationale.** People bring habits from every other window they use. A custom
response to a familiar gesture makes the same action mean something different
in QuickFile and forces the user to learn an exception. The cost is especially
high for gestures used frequently and without visible labels.

**Scope.** This applies to title-bar gestures, window movement, standard
window controls, keyboard conventions, and other interactions whose meaning
is established by the host platform. QuickFile may add a custom action only
when there is no established platform meaning or when the user explicitly
chooses a different mode.

**When to revisit.** If custom window chrome prevents delegation to the
platform, preserve the platform's semantic behavior in the replacement and
document the exception before introducing a new gesture meaning.

**Verification.** The [title bar tests](../tests/product-editing/titlebar.spec.ts)
verify that double-clicking the title bar does not request an
application-specific window width. Native builds must retain the platform
drag-region handling that receives the gesture.

### D-009: Apply reversible preferences immediately

**Decision.** Preferences that change QuickFile's own, low-risk, reversible
behavior take effect as soon as the user changes the control and are saved in
the background. They do not need an **Apply** or **Save** button. Show progress
only when persistence takes noticeable time; if persistence fails, keep the
in-process choice active, clearly say that it was not saved, and provide a
retry. Never show a successful-save message after every ordinary change.

Use an explicit **Apply** or **Confirm** action when a choice changes operating
system state, affects multiple files or external applications, or has a scope
the user should inspect before committing. The preview must show that scope
and the confirmation must report the resulting status. A button that performs
an inherently explicit action, such as adding or removing a monitored folder,
does not require a second confirmation.

**Rationale.** Immediate application keeps small, easily reversible preferences
fast and predictable. Confirmation protects against changes whose side effects
extend beyond the current QuickFile window or are costly to undo. Separating
in-process application from persistence also lets the user continue working
when the settings file is temporarily unavailable without falsely claiming
that the preference survived a restart.

**Scope.** This rule covers application preferences such as theme, language,
update behavior, and **Share with**. File-association changes and other
system-level or batch operations require an explicit confirmation when their
affected scope is not already unambiguous. All settings pages must use the
same distinction and must describe any exception in their feature
specification.

**When to revisit.** Reconsider this rule if QuickFile adds preferences with
irreversible effects, cross-device synchronization, permission changes, or
transactions that span several independent systems.

**Verification.** Check immediate UI updates and background persistence for
[theme and language](specs/0.3/settings.md) and
[Share with](specs/0.5.0/requirements.md#4-agents). Check preview,
confirmation, and system readback for
[file-type associations](specs/0.4.0/requirements.md#2-文件类型绑定).

### D-010: Preserve the full HTML viewport

**Decision.** The **Document outline** button toggles a narrow column on
the left of the HTML preview. The page fills the remaining width, so the
outline never covers it. Choosing a heading or clicking the page leaves
the column open. Closing it restores the full viewport, with no gutter
or invisible strip intercepting clicks.

**Rationale.** QuickFile can place the Markdown outline in a margin it
controls. An HTML page may put a navigation button at that same edge.
Even a transparent strip can intercept clicks. Reserving a narrow gutter
instead can push the page across a responsive breakpoint and turn a row of
links into a menu before the reader has even opened the outline.

Hovering over the Markdown rail lets readers glance at the outline. A pin
turns that glance into a lasting layout choice. In HTML the reader already
clicks a toolbar button. Showing a popover first would cover the page and
require a second click to keep the outline open. Instead, the page can
reflow once when the reader opens the column and stay put between jumps.

**Scope.** Apply this rule to HTML in **Preview**, **Split view**, and
**Focus Mode**. In Split view, take space only from the preview, never the
source editor. In Focus Mode, place the outline button beside the exit
control. When it fades out, clicks must reach the page beneath it.

**When to revisit.** Consider another entry point only if it preserves both
the page's available width and access to controls along its edges.

**Verification.** The [outline tests](../tests/product-editing/floating-outline.spec.ts)
click a control at the left edge, jump between headings with the column open,
and verify that closing it restores the full preview width without moving
the source editor. They also check that the hidden Focus Mode button no
longer intercepts clicks.
