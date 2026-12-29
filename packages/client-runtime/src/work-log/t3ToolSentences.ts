import { msg } from "gt-i18n";

/**
 * Whole sentences for each T3 MCP tool row, keyed by the tool's labels from
 * `@t3tools/shared/t3McpToolPresentation`. Resolve with `{ status }`, and for
 * `changeRequest` also `{ changeRequest, number }`.
 */
export interface T3ToolSentence {
  readonly detail: string;
  readonly changeRequest?: string;
}

export function t3ToolSentence(labels: ReadonlyArray<string>): T3ToolSentence | undefined {
  return T3_TOOL_SENTENCES.get(labels.join("\n"));
}

const T3_TOOL_SENTENCES: ReadonlyMap<string, T3ToolSentence> = new Map<string, T3ToolSentence>([
  [
    "Link\nLinking\nLinked\na pull request",
    {
      detail: msg(
        "{status, select, inProgress {Linking a pull request} completed {Linked a pull request} failed {Failed to link a pull request} declined {Declined to link a pull request} stopped {Stopped linking a pull request} other {Linking a pull request}}",
      ),
      changeRequest: msg(
        "{status, select, inProgress {Linking {changeRequest} #{number}} completed {Linked {changeRequest} #{number}} failed {Failed to link {changeRequest} #{number}} declined {Declined to link {changeRequest} #{number}} stopped {Stopped linking {changeRequest} #{number}} other {Linking {changeRequest} #{number}}}",
      ),
    },
  ],
  [
    "Link\nLinking\nLinked\npull requests",
    {
      detail: msg(
        "{status, select, inProgress {Linking pull requests} completed {Linked pull requests} failed {Failed to link pull requests} declined {Declined to link pull requests} stopped {Stopped linking pull requests} other {Linking pull requests}}",
      ),
      changeRequest: msg(
        "{status, select, inProgress {Linking {changeRequest} #{number}} completed {Linked {changeRequest} #{number}} failed {Failed to link {changeRequest} #{number}} declined {Declined to link {changeRequest} #{number}} stopped {Stopped linking {changeRequest} #{number}} other {Linking {changeRequest} #{number}}}",
      ),
    },
  ],
  [
    "Unlink\nUnlinking\nUnlinked\na pull request",
    {
      detail: msg(
        "{status, select, inProgress {Unlinking a pull request} completed {Unlinked a pull request} failed {Failed to unlink a pull request} declined {Declined to unlink a pull request} stopped {Stopped unlinking a pull request} other {Unlinking a pull request}}",
      ),
      changeRequest: msg(
        "{status, select, inProgress {Unlinking {changeRequest} #{number}} completed {Unlinked {changeRequest} #{number}} failed {Failed to unlink {changeRequest} #{number}} declined {Declined to unlink {changeRequest} #{number}} stopped {Stopped unlinking {changeRequest} #{number}} other {Unlinking {changeRequest} #{number}}}",
      ),
    },
  ],
  [
    "Unlink\nUnlinking\nUnlinked\npull requests by state",
    {
      detail: msg(
        "{status, select, inProgress {Unlinking pull requests by state} completed {Unlinked pull requests by state} failed {Failed to unlink pull requests by state} declined {Declined to unlink pull requests by state} stopped {Stopped unlinking pull requests by state} other {Unlinking pull requests by state}}",
      ),
      changeRequest: msg(
        "{status, select, inProgress {Unlinking {changeRequest} #{number}} completed {Unlinked {changeRequest} #{number}} failed {Failed to unlink {changeRequest} #{number}} declined {Declined to unlink {changeRequest} #{number}} stopped {Stopped unlinking {changeRequest} #{number}} other {Unlinking {changeRequest} #{number}}}",
      ),
    },
  ],
  [
    "Check\nChecking\nChecked\nlinked pull requests",
    {
      detail: msg(
        "{status, select, inProgress {Checking linked pull requests} completed {Checked linked pull requests} failed {Failed to check linked pull requests} declined {Declined to check linked pull requests} stopped {Stopped checking linked pull requests} other {Checking linked pull requests}}",
      ),
    },
  ],
  [
    "Watch\nWatching\nWatching\na pull request",
    {
      detail: msg(
        "{status, select, inProgress {Watching a pull request} completed {Watching a pull request} failed {Failed to watch a pull request} declined {Declined to watch a pull request} stopped {Stopped watching a pull request} other {Watching a pull request}}",
      ),
      changeRequest: msg(
        "{status, select, inProgress {Watching {changeRequest} #{number}} completed {Watching {changeRequest} #{number}} failed {Failed to watch {changeRequest} #{number}} declined {Declined to watch {changeRequest} #{number}} stopped {Stopped watching {changeRequest} #{number}} other {Watching {changeRequest} #{number}}}",
      ),
    },
  ],
  [
    "Stop watching\nUnwatching\nStopped watching\na pull request",
    {
      detail: msg(
        "{status, select, inProgress {Unwatching a pull request} completed {Stopped watching a pull request} failed {Failed to stop watching a pull request} declined {Declined to stop watching a pull request} stopped {Stopped unwatching a pull request} other {Unwatching a pull request}}",
      ),
      changeRequest: msg(
        "{status, select, inProgress {Unwatching {changeRequest} #{number}} completed {Stopped watching {changeRequest} #{number}} failed {Failed to stop watching {changeRequest} #{number}} declined {Declined to stop watching {changeRequest} #{number}} stopped {Stopped unwatching {changeRequest} #{number}} other {Unwatching {changeRequest} #{number}}}",
      ),
    },
  ],
  [
    "Write\nWriting\nStarted writing\nreview guides",
    {
      detail: msg(
        "{status, select, inProgress {Writing review guides} completed {Started writing review guides} failed {Failed to write review guides} declined {Declined to write review guides} stopped {Stopped writing review guides} other {Writing review guides}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\na review guide",
    {
      detail: msg(
        "{status, select, inProgress {Reading a review guide} completed {Read a review guide} failed {Failed to read a review guide} declined {Declined to read a review guide} stopped {Stopped reading a review guide} other {Reading a review guide}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nissues",
    {
      detail: msg(
        "{status, select, inProgress {Listing issues} completed {Listed issues} failed {Failed to list issues} declined {Declined to list issues} stopped {Stopped listing issues} other {Listing issues}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nan issue",
    {
      detail: msg(
        "{status, select, inProgress {Reading an issue} completed {Read an issue} failed {Failed to read an issue} declined {Declined to read an issue} stopped {Stopped reading an issue} other {Reading an issue}}",
      ),
    },
  ],
  [
    "File\nFiling\nFiled\nan issue",
    {
      detail: msg(
        "{status, select, inProgress {Filing an issue} completed {Filed an issue} failed {Failed to file an issue} declined {Declined to file an issue} stopped {Stopped filing an issue} other {Filing an issue}}",
      ),
    },
  ],
  [
    "Comment on\nCommenting on\nCommented on\nan issue",
    {
      detail: msg(
        "{status, select, inProgress {Commenting on an issue} completed {Commented on an issue} failed {Failed to comment on an issue} declined {Declined to comment on an issue} stopped {Stopped commenting on an issue} other {Commenting on an issue}}",
      ),
    },
  ],
  [
    "Change\nChanging\nChanged\nan issue's state",
    {
      detail: msg(
        "{status, select, inProgress {Changing an issue's state} completed {Changed an issue's state} failed {Failed to change an issue's state} declined {Declined to change an issue's state} stopped {Stopped changing an issue's state} other {Changing an issue's state}}",
      ),
    },
  ],
  [
    "Link\nLinking\nLinked\nan issue",
    {
      detail: msg(
        "{status, select, inProgress {Linking an issue} completed {Linked an issue} failed {Failed to link an issue} declined {Declined to link an issue} stopped {Stopped linking an issue} other {Linking an issue}}",
      ),
    },
  ],
  [
    "Unlink\nUnlinking\nUnlinked\nan issue",
    {
      detail: msg(
        "{status, select, inProgress {Unlinking an issue} completed {Unlinked an issue} failed {Failed to unlink an issue} declined {Declined to unlink an issue} stopped {Stopped unlinking an issue} other {Unlinking an issue}}",
      ),
    },
  ],
  [
    "Check\nChecking\nChecked\nlinked issues",
    {
      detail: msg(
        "{status, select, inProgress {Checking linked issues} completed {Checked linked issues} failed {Failed to check linked issues} declined {Declined to check linked issues} stopped {Stopped checking linked issues} other {Checking linked issues}}",
      ),
    },
  ],
  [
    "Get\nGetting\nGot\norchestration capabilities",
    {
      detail: msg(
        "{status, select, inProgress {Getting orchestration capabilities} completed {Got orchestration capabilities} failed {Failed to get orchestration capabilities} declined {Declined to get orchestration capabilities} stopped {Stopped getting orchestration capabilities} other {Getting orchestration capabilities}}",
      ),
    },
  ],
  [
    "Delegate\nDelegating\nDelegated\na child task",
    {
      detail: msg(
        "{status, select, inProgress {Delegating a child task} completed {Delegated a child task} failed {Failed to delegate a child task} declined {Declined to delegate a child task} stopped {Stopped delegating a child task} other {Delegating a child task}}",
      ),
    },
  ],
  [
    "Get\nGetting\nGot\ndelegated task status",
    {
      detail: msg(
        "{status, select, inProgress {Getting delegated task status} completed {Got delegated task status} failed {Failed to get delegated task status} declined {Declined to get delegated task status} stopped {Stopped getting delegated task status} other {Getting delegated task status}}",
      ),
    },
  ],
  [
    "Cancel\nCanceling\nRequested cancellation of\na delegated task",
    {
      detail: msg(
        "{status, select, inProgress {Canceling a delegated task} completed {Requested cancellation of a delegated task} failed {Failed to cancel a delegated task} declined {Declined to cancel a delegated task} stopped {Stopped canceling a delegated task} other {Canceling a delegated task}}",
      ),
    },
  ],
  [
    "Schedule\nScheduling\nScheduled\na task",
    {
      detail: msg(
        "{status, select, inProgress {Scheduling a task} completed {Scheduled a task} failed {Failed to schedule a task} declined {Declined to schedule a task} stopped {Stopped scheduling a task} other {Scheduling a task}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nscheduled tasks",
    {
      detail: msg(
        "{status, select, inProgress {Listing scheduled tasks} completed {Listed scheduled tasks} failed {Failed to list scheduled tasks} declined {Declined to list scheduled tasks} stopped {Stopped listing scheduled tasks} other {Listing scheduled tasks}}",
      ),
    },
  ],
  [
    "Update\nUpdating\nUpdated\na scheduled task",
    {
      detail: msg(
        "{status, select, inProgress {Updating a scheduled task} completed {Updated a scheduled task} failed {Failed to update a scheduled task} declined {Declined to update a scheduled task} stopped {Stopped updating a scheduled task} other {Updating a scheduled task}}",
      ),
    },
  ],
  [
    "Delete\nDeleting\nRequested deletion of\na scheduled task",
    {
      detail: msg(
        "{status, select, inProgress {Deleting a scheduled task} completed {Requested deletion of a scheduled task} failed {Failed to delete a scheduled task} declined {Declined to delete a scheduled task} stopped {Stopped deleting a scheduled task} other {Deleting a scheduled task}}",
      ),
    },
  ],
  [
    "Ask for\nAsking for\nAsked for\na secret",
    {
      detail: msg(
        "{status, select, inProgress {Asking for a secret} completed {Asked for a secret} failed {Failed to ask for a secret} declined {Declined to ask for a secret} stopped {Stopped asking for a secret} other {Asking for a secret}}",
      ),
    },
  ],
  [
    "Create\nCreating\nCreated\nT3 threads",
    {
      detail: msg(
        "{status, select, inProgress {Creating T3 threads} completed {Created T3 threads} failed {Failed to create T3 threads} declined {Declined to create T3 threads} stopped {Stopped creating T3 threads} other {Creating T3 threads}}",
      ),
    },
  ],
  [
    "Start\nStarting\nStarted\na T3 thread",
    {
      detail: msg(
        "{status, select, inProgress {Starting a T3 thread} completed {Started a T3 thread} failed {Failed to start a T3 thread} declined {Declined to start a T3 thread} stopped {Stopped starting a T3 thread} other {Starting a T3 thread}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nT3 threads",
    {
      detail: msg(
        "{status, select, inProgress {Listing T3 threads} completed {Listed T3 threads} failed {Failed to list T3 threads} declined {Declined to list T3 threads} stopped {Stopped listing T3 threads} other {Listing T3 threads}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\na T3 thread",
    {
      detail: msg(
        "{status, select, inProgress {Reading a T3 thread} completed {Read a T3 thread} failed {Failed to read a T3 thread} declined {Declined to read a T3 thread} stopped {Stopped reading a T3 thread} other {Reading a T3 thread}}",
      ),
    },
  ],
  [
    "Send\nSending\nSent\nto a T3 thread",
    {
      detail: msg(
        "{status, select, inProgress {Sending to a T3 thread} completed {Sent to a T3 thread} failed {Failed to send to a T3 thread} declined {Declined to send to a T3 thread} stopped {Stopped sending to a T3 thread} other {Sending to a T3 thread}}",
      ),
    },
  ],
  [
    "Wait\nWaiting\nWaited\nfor a T3 thread",
    {
      detail: msg(
        "{status, select, inProgress {Waiting for a T3 thread} completed {Waited for a T3 thread} failed {Failed to wait for a T3 thread} declined {Declined to wait for a T3 thread} stopped {Stopped waiting for a T3 thread} other {Waiting for a T3 thread}}",
      ),
    },
  ],
  [
    "Stop\nStopping\nRequested a stop for\na workflow",
    {
      detail: msg(
        "{status, select, inProgress {Stopping a workflow} completed {Requested a stop for a workflow} failed {Failed to stop a workflow} declined {Declined to stop a workflow} stopped {Stopped stopping a workflow} other {Stopping a workflow}}",
      ),
    },
  ],
  [
    "Update\nUpdating\nUpdated\nbackground waits",
    {
      detail: msg(
        "{status, select, inProgress {Updating background waits} completed {Updated background waits} failed {Failed to update background waits} declined {Declined to update background waits} stopped {Stopped updating background waits} other {Updating background waits}}",
      ),
    },
  ],
  [
    "Interrupt\nInterrupting\nRequested an interrupt of\na T3 thread",
    {
      detail: msg(
        "{status, select, inProgress {Interrupting a T3 thread} completed {Requested an interrupt of a T3 thread} failed {Failed to interrupt a T3 thread} declined {Declined to interrupt a T3 thread} stopped {Stopped interrupting a T3 thread} other {Interrupting a T3 thread}}",
      ),
    },
  ],
  [
    "Hand off\nHanding off\nHanded off\nthread to a git worktree",
    {
      detail: msg(
        "{status, select, inProgress {Handing off thread to a git worktree} completed {Handed off thread to a git worktree} failed {Failed to hand off thread to a git worktree} declined {Declined to hand off thread to a git worktree} stopped {Stopped handing off thread to a git worktree} other {Handing off thread to a git worktree}}",
      ),
    },
  ],
  [
    "Get\nGetting\nGot\nthread worktree status",
    {
      detail: msg(
        "{status, select, inProgress {Getting thread worktree status} completed {Got thread worktree status} failed {Failed to get thread worktree status} declined {Declined to get thread worktree status} stopped {Stopped getting thread worktree status} other {Getting thread worktree status}}",
      ),
    },
  ],
  [
    "Get\nGetting\nGot\npreview browser status",
    {
      detail: msg(
        "{status, select, inProgress {Getting preview browser status} completed {Got preview browser status} failed {Failed to get preview browser status} declined {Declined to get preview browser status} stopped {Stopped getting preview browser status} other {Getting preview browser status}}",
      ),
    },
  ],
  [
    "Open\nOpening\nOpened\na page in the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Opening a page in the preview browser} completed {Opened a page in the preview browser} failed {Failed to open a page in the preview browser} declined {Declined to open a page in the preview browser} stopped {Stopped opening a page in the preview browser} other {Opening a page in the preview browser}}",
      ),
    },
  ],
  [
    "Navigate\nNavigating\nNavigated\nthe preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Navigating the preview browser} completed {Navigated the preview browser} failed {Failed to navigate the preview browser} declined {Declined to navigate the preview browser} stopped {Stopped navigating the preview browser} other {Navigating the preview browser}}",
      ),
    },
  ],
  [
    "Respond\nResponding\nResponded\nto a preview browser dialog",
    {
      detail: msg(
        "{status, select, inProgress {Responding to a preview browser dialog} completed {Responded to a preview browser dialog} failed {Failed to respond to a preview browser dialog} declined {Declined to respond to a preview browser dialog} stopped {Stopped responding to a preview browser dialog} other {Responding to a preview browser dialog}}",
      ),
    },
  ],
  [
    "Take a snapshot of\nTaking a snapshot of\nTook a snapshot of\nthe preview page",
    {
      detail: msg(
        "{status, select, inProgress {Taking a snapshot of the preview page} completed {Took a snapshot of the preview page} failed {Failed to take a snapshot of the preview page} declined {Declined to take a snapshot of the preview page} stopped {Stopped taking a snapshot of the preview page} other {Taking a snapshot of the preview page}}",
      ),
    },
  ],
  [
    "Use\nUsing\nUsed\nthe preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Using the preview browser} completed {Used the preview browser} failed {Failed to use the preview browser} declined {Declined to use the preview browser} stopped {Stopped using the preview browser} other {Using the preview browser}}",
      ),
    },
  ],
  [
    "Click\nClicking\nClicked\nin the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Clicking in the preview browser} completed {Clicked in the preview browser} failed {Failed to click in the preview browser} declined {Declined to click in the preview browser} stopped {Stopped clicking in the preview browser} other {Clicking in the preview browser}}",
      ),
    },
  ],
  [
    "Press\nPressing\nPressed\na key in the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Pressing a key in the preview browser} completed {Pressed a key in the preview browser} failed {Failed to press a key in the preview browser} declined {Declined to press a key in the preview browser} stopped {Stopped pressing a key in the preview browser} other {Pressing a key in the preview browser}}",
      ),
    },
  ],
  [
    "Type\nTyping\nTyped\nin the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Typing in the preview browser} completed {Typed in the preview browser} failed {Failed to type in the preview browser} declined {Declined to type in the preview browser} stopped {Stopped typing in the preview browser} other {Typing in the preview browser}}",
      ),
    },
  ],
  [
    "Hover\nHovering\nHovered\nin the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Hovering in the preview browser} completed {Hovered in the preview browser} failed {Failed to hover in the preview browser} declined {Declined to hover in the preview browser} stopped {Stopped hovering in the preview browser} other {Hovering in the preview browser}}",
      ),
    },
  ],
  [
    "Choose\nChoosing\nChose\nan option in the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Choosing an option in the preview browser} completed {Chose an option in the preview browser} failed {Failed to choose an option in the preview browser} declined {Declined to choose an option in the preview browser} stopped {Stopped choosing an option in the preview browser} other {Choosing an option in the preview browser}}",
      ),
    },
  ],
  [
    "Drag\nDragging\nDragged\nin the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Dragging in the preview browser} completed {Dragged in the preview browser} failed {Failed to drag in the preview browser} declined {Declined to drag in the preview browser} stopped {Stopped dragging in the preview browser} other {Dragging in the preview browser}}",
      ),
    },
  ],
  [
    "Upload\nUploading\nUploaded\nfiles to the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Uploading files to the preview browser} completed {Uploaded files to the preview browser} failed {Failed to upload files to the preview browser} declined {Declined to upload files to the preview browser} stopped {Stopped uploading files to the preview browser} other {Uploading files to the preview browser}}",
      ),
    },
  ],
  [
    "Scroll\nScrolling\nScrolled\nthe preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Scrolling the preview browser} completed {Scrolled the preview browser} failed {Failed to scroll the preview browser} declined {Declined to scroll the preview browser} stopped {Stopped scrolling the preview browser} other {Scrolling the preview browser}}",
      ),
    },
  ],
  [
    "Resize\nResizing\nResized\nthe preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Resizing the preview browser} completed {Resized the preview browser} failed {Failed to resize the preview browser} declined {Declined to resize the preview browser} stopped {Stopped resizing the preview browser} other {Resizing the preview browser}}",
      ),
    },
  ],
  [
    "Evaluate\nEvaluating\nEvaluated\nscript in the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Evaluating script in the preview browser} completed {Evaluated script in the preview browser} failed {Failed to evaluate script in the preview browser} declined {Declined to evaluate script in the preview browser} stopped {Stopped evaluating script in the preview browser} other {Evaluating script in the preview browser}}",
      ),
    },
  ],
  [
    "Wait\nWaiting\nWaited\nfor the preview page",
    {
      detail: msg(
        "{status, select, inProgress {Waiting for the preview page} completed {Waited for the preview page} failed {Failed to wait for the preview page} declined {Declined to wait for the preview page} stopped {Stopped waiting for the preview page} other {Waiting for the preview page}}",
      ),
    },
  ],
  [
    "Set\nSetting\nSet\npreview browser appearance",
    {
      detail: msg(
        "{status, select, inProgress {Setting preview browser appearance} completed {Set preview browser appearance} failed {Failed to set preview browser appearance} declined {Declined to set preview browser appearance} stopped {Stopped setting preview browser appearance} other {Setting preview browser appearance}}",
      ),
    },
  ],
  [
    "Start\nStarting\nStarted\nrecording the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Starting recording the preview browser} completed {Started recording the preview browser} failed {Failed to start recording the preview browser} declined {Declined to start recording the preview browser} stopped {Stopped starting recording the preview browser} other {Starting recording the preview browser}}",
      ),
    },
  ],
  [
    "Stop\nStopping\nStopped\nrecording the preview browser",
    {
      detail: msg(
        "{status, select, inProgress {Stopping recording the preview browser} completed {Stopped recording the preview browser} failed {Failed to stop recording the preview browser} declined {Declined to stop recording the preview browser} stopped {Stopped stopping recording the preview browser} other {Stopping recording the preview browser}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nsimulators and emulators",
    {
      detail: msg(
        "{status, select, inProgress {Listing simulators and emulators} completed {Listed simulators and emulators} failed {Failed to list simulators and emulators} declined {Declined to list simulators and emulators} stopped {Stopped listing simulators and emulators} other {Listing simulators and emulators}}",
      ),
    },
  ],
  [
    "Open\nOpening\nOpened\na device in the Device panel",
    {
      detail: msg(
        "{status, select, inProgress {Opening a device in the Device panel} completed {Opened a device in the Device panel} failed {Failed to open a device in the Device panel} declined {Declined to open a device in the Device panel} stopped {Stopped opening a device in the Device panel} other {Opening a device in the Device panel}}",
      ),
    },
  ],
  [
    "Take a screenshot of\nTaking a screenshot of\nTook a screenshot of\nthe device",
    {
      detail: msg(
        "{status, select, inProgress {Taking a screenshot of the device} completed {Took a screenshot of the device} failed {Failed to take a screenshot of the device} declined {Declined to take a screenshot of the device} stopped {Stopped taking a screenshot of the device} other {Taking a screenshot of the device}}",
      ),
    },
  ],
  [
    "Close\nClosing\nClosed\na device",
    {
      detail: msg(
        "{status, select, inProgress {Closing a device} completed {Closed a device} failed {Failed to close a device} declined {Declined to close a device} stopped {Stopped closing a device} other {Closing a device}}",
      ),
    },
  ],
  [
    "Run\nRunning\nRequested a run of\na scheduled task",
    {
      detail: msg(
        "{status, select, inProgress {Running a scheduled task} completed {Requested a run of a scheduled task} failed {Failed to run a scheduled task} declined {Declined to run a scheduled task} stopped {Stopped running a scheduled task} other {Running a scheduled task}}",
      ),
    },
  ],
  [
    "Manage\nManaging\nManaged\nqueued messages",
    {
      detail: msg(
        "{status, select, inProgress {Managing queued messages} completed {Managed queued messages} failed {Failed to manage queued messages} declined {Declined to manage queued messages} stopped {Stopped managing queued messages} other {Managing queued messages}}",
      ),
    },
  ],
  [
    "Handle\nHandling\nHandled\npending questions",
    {
      detail: msg(
        "{status, select, inProgress {Handling pending questions} completed {Handled pending questions} failed {Failed to handle pending questions} declined {Declined to handle pending questions} stopped {Stopped handling pending questions} other {Handling pending questions}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nqueued messages",
    {
      detail: msg(
        "{status, select, inProgress {Listing queued messages} completed {Listed queued messages} failed {Failed to list queued messages} declined {Declined to list queued messages} stopped {Stopped listing queued messages} other {Listing queued messages}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\na queued message",
    {
      detail: msg(
        "{status, select, inProgress {Reading a queued message} completed {Read a queued message} failed {Failed to read a queued message} declined {Declined to read a queued message} stopped {Stopped reading a queued message} other {Reading a queued message}}",
      ),
    },
  ],
  [
    "Edit\nEditing\nEdited\na queued message",
    {
      detail: msg(
        "{status, select, inProgress {Editing a queued message} completed {Edited a queued message} failed {Failed to edit a queued message} declined {Declined to edit a queued message} stopped {Stopped editing a queued message} other {Editing a queued message}}",
      ),
    },
  ],
  [
    "Cancel\nCanceling\nRequested cancellation of\na queued run",
    {
      detail: msg(
        "{status, select, inProgress {Canceling a queued run} completed {Requested cancellation of a queued run} failed {Failed to cancel a queued run} declined {Declined to cancel a queued run} stopped {Stopped canceling a queued run} other {Canceling a queued run}}",
      ),
    },
  ],
  [
    "Reorder\nReordering\nReordered\na queued run",
    {
      detail: msg(
        "{status, select, inProgress {Reordering a queued run} completed {Reordered a queued run} failed {Failed to reorder a queued run} declined {Declined to reorder a queued run} stopped {Stopped reordering a queued run} other {Reordering a queued run}}",
      ),
    },
  ],
  [
    "Steer with\nSteering with\nRequested steering with\na queued message",
    {
      detail: msg(
        "{status, select, inProgress {Steering with a queued message} completed {Requested steering with a queued message} failed {Failed to steer with a queued message} declined {Declined to steer with a queued message} stopped {Stopped steering with a queued message} other {Steering with a queued message}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\npending questions",
    {
      detail: msg(
        "{status, select, inProgress {Listing pending questions} completed {Listed pending questions} failed {Failed to list pending questions} declined {Declined to list pending questions} stopped {Stopped listing pending questions} other {Listing pending questions}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\npending questions",
    {
      detail: msg(
        "{status, select, inProgress {Reading pending questions} completed {Read pending questions} failed {Failed to read pending questions} declined {Declined to read pending questions} stopped {Stopped reading pending questions} other {Reading pending questions}}",
      ),
    },
  ],
  [
    "Answer\nAnswering\nAnswered\npending questions",
    {
      detail: msg(
        "{status, select, inProgress {Answering pending questions} completed {Answered pending questions} failed {Failed to answer pending questions} declined {Declined to answer pending questions} stopped {Stopped answering pending questions} other {Answering pending questions}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nthread configuration",
    {
      detail: msg(
        "{status, select, inProgress {Reading thread configuration} completed {Read thread configuration} failed {Failed to read thread configuration} declined {Declined to read thread configuration} stopped {Stopped reading thread configuration} other {Reading thread configuration}}",
      ),
    },
  ],
  [
    "Use\nUsing\nUsed\nthread model settings",
    {
      detail: msg(
        "{status, select, inProgress {Using thread model settings} completed {Used thread model settings} failed {Failed to use thread model settings} declined {Declined to use thread model settings} stopped {Stopped using thread model settings} other {Using thread model settings}}",
      ),
    },
  ],
  [
    "Use\nUsing\nUsed\nthread transfers",
    {
      detail: msg(
        "{status, select, inProgress {Using thread transfers} completed {Used thread transfers} failed {Failed to use thread transfers} declined {Declined to use thread transfers} stopped {Stopped using thread transfers} other {Using thread transfers}}",
      ),
    },
  ],
  [
    "Fork\nForking\nRequested a fork of\nthis thread",
    {
      detail: msg(
        "{status, select, inProgress {Forking this thread} completed {Requested a fork of this thread} failed {Failed to fork this thread} declined {Declined to fork this thread} stopped {Stopped forking this thread} other {Forking this thread}}",
      ),
    },
  ],
  [
    "Merge\nMerging\nRequested a merge of\nthread context",
    {
      detail: msg(
        "{status, select, inProgress {Merging thread context} completed {Requested a merge of thread context} failed {Failed to merge thread context} declined {Declined to merge thread context} stopped {Stopped merging thread context} other {Merging thread context}}",
      ),
    },
  ],
  [
    "Search\nSearching\nSearched\nthread content",
    {
      detail: msg(
        "{status, select, inProgress {Searching thread content} completed {Searched thread content} failed {Failed to search thread content} declined {Declined to search thread content} stopped {Stopped searching thread content} other {Searching thread content}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nthread transfers",
    {
      detail: msg(
        "{status, select, inProgress {Reading thread transfers} completed {Read thread transfers} failed {Failed to read thread transfers} declined {Declined to read thread transfers} stopped {Stopped reading thread transfers} other {Reading thread transfers}}",
      ),
    },
  ],
  [
    "Organize\nOrganizing\nOrganized\na thread",
    {
      detail: msg(
        "{status, select, inProgress {Organizing a thread} completed {Organized a thread} failed {Failed to organize a thread} declined {Declined to organize a thread} stopped {Stopped organizing a thread} other {Organizing a thread}}",
      ),
    },
  ],
  [
    "Update\nUpdating\nUpdated\nT3 thread metadata",
    {
      detail: msg(
        "{status, select, inProgress {Updating T3 thread metadata} completed {Updated T3 thread metadata} failed {Failed to update T3 thread metadata} declined {Declined to update T3 thread metadata} stopped {Stopped updating T3 thread metadata} other {Updating T3 thread metadata}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nworkspace branches",
    {
      detail: msg(
        "{status, select, inProgress {Listing workspace branches} completed {Listed workspace branches} failed {Failed to list workspace branches} declined {Declined to list workspace branches} stopped {Stopped listing workspace branches} other {Listing workspace branches}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\npreview tabs",
    {
      detail: msg(
        "{status, select, inProgress {Listing preview tabs} completed {Listed preview tabs} failed {Failed to list preview tabs} declined {Declined to list preview tabs} stopped {Stopped listing preview tabs} other {Listing preview tabs}}",
      ),
    },
  ],
  [
    "Close\nClosing\nClosed\na preview tab",
    {
      detail: msg(
        "{status, select, inProgress {Closing a preview tab} completed {Closed a preview tab} failed {Failed to close a preview tab} declined {Declined to close a preview tab} stopped {Stopped closing a preview tab} other {Closing a preview tab}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nenvironment preferences",
    {
      detail: msg(
        "{status, select, inProgress {Reading environment preferences} completed {Read environment preferences} failed {Failed to read environment preferences} declined {Declined to read environment preferences} stopped {Stopped reading environment preferences} other {Reading environment preferences}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nlinked environments",
    {
      detail: msg(
        "{status, select, inProgress {Listing linked environments} completed {Listed linked environments} failed {Failed to list linked environments} declined {Declined to list linked environments} stopped {Stopped listing linked environments} other {Listing linked environments}}",
      ),
    },
  ],
  [
    "Ask to link\nAsking to link\nAsked to link\nan environment",
    {
      detail: msg(
        "{status, select, inProgress {Asking to link an environment} completed {Asked to link an environment} failed {Failed to ask to link an environment} declined {Declined to ask to link an environment} stopped {Stopped asking to link an environment} other {Asking to link an environment}}",
      ),
    },
  ],
  [
    "Forget\nForgetting\nForgot\na linked environment",
    {
      detail: msg(
        "{status, select, inProgress {Forgetting a linked environment} completed {Forgot a linked environment} failed {Failed to forget a linked environment} declined {Declined to forget a linked environment} stopped {Stopped forgetting a linked environment} other {Forgetting a linked environment}}",
      ),
    },
  ],
  [
    "Update\nUpdating\nUpdated\nenvironment preferences",
    {
      detail: msg(
        "{status, select, inProgress {Updating environment preferences} completed {Updated environment preferences} failed {Failed to update environment preferences} declined {Declined to update environment preferences} stopped {Stopped updating environment preferences} other {Updating environment preferences}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nthemes",
    {
      detail: msg(
        "{status, select, inProgress {Reading themes} completed {Read themes} failed {Failed to read themes} declined {Declined to read themes} stopped {Stopped reading themes} other {Reading themes}}",
      ),
    },
  ],
  [
    "Set\nSetting\nSet\nthe theme",
    {
      detail: msg(
        "{status, select, inProgress {Setting the theme} completed {Set the theme} failed {Failed to set the theme} declined {Declined to set the theme} stopped {Stopped setting the theme} other {Setting the theme}}",
      ),
    },
  ],
  [
    "Launch\nLaunching\nLaunched\na project thread",
    {
      detail: msg(
        "{status, select, inProgress {Launching a project thread} completed {Launched a project thread} failed {Failed to launch a project thread} declined {Declined to launch a project thread} stopped {Stopped launching a project thread} other {Launching a project thread}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\nprojects",
    {
      detail: msg(
        "{status, select, inProgress {Listing projects} completed {Listed projects} failed {Failed to list projects} declined {Declined to list projects} stopped {Stopped listing projects} other {Listing projects}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\na project",
    {
      detail: msg(
        "{status, select, inProgress {Reading a project} completed {Read a project} failed {Failed to read a project} declined {Declined to read a project} stopped {Stopped reading a project} other {Reading a project}}",
      ),
    },
  ],
  [
    "Register\nRegistering\nRegistered\na project",
    {
      detail: msg(
        "{status, select, inProgress {Registering a project} completed {Registered a project} failed {Failed to register a project} declined {Declined to register a project} stopped {Stopped registering a project} other {Registering a project}}",
      ),
    },
  ],
  [
    "Update\nUpdating\nUpdated\na project",
    {
      detail: msg(
        "{status, select, inProgress {Updating a project} completed {Updated a project} failed {Failed to update a project} declined {Declined to update a project} stopped {Stopped updating a project} other {Updating a project}}",
      ),
    },
  ],
  [
    "Delete\nDeleting\nDeleted\na project",
    {
      detail: msg(
        "{status, select, inProgress {Deleting a project} completed {Deleted a project} failed {Failed to delete a project} declined {Declined to delete a project} stopped {Stopped deleting a project} other {Deleting a project}}",
      ),
    },
  ],
  [
    "Clone\nCloning\nCloned\na repository",
    {
      detail: msg(
        "{status, select, inProgress {Cloning a repository} completed {Cloned a repository} failed {Failed to clone a repository} declined {Declined to clone a repository} stopped {Stopped cloning a repository} other {Cloning a repository}}",
      ),
    },
  ],
  [
    "Prepare\nPreparing\nPrepared\nan attachment upload",
    {
      detail: msg(
        "{status, select, inProgress {Preparing an attachment upload} completed {Prepared an attachment upload} failed {Failed to prepare an attachment upload} declined {Declined to prepare an attachment upload} stopped {Stopped preparing an attachment upload} other {Preparing an attachment upload}}",
      ),
    },
  ],
  [
    "Discard\nDiscarding\nDiscarded\na pending attachment",
    {
      detail: msg(
        "{status, select, inProgress {Discarding a pending attachment} completed {Discarded a pending attachment} failed {Failed to discard a pending attachment} declined {Declined to discard a pending attachment} stopped {Stopped discarding a pending attachment} other {Discarding a pending attachment}}",
      ),
    },
  ],
  [
    "Send\nSending\nSent\nattachments",
    {
      detail: msg(
        "{status, select, inProgress {Sending attachments} completed {Sent attachments} failed {Failed to send attachments} declined {Declined to send attachments} stopped {Stopped sending attachments} other {Sending attachments}}",
      ),
    },
  ],
  [
    "Preview\nPreviewing\nPreviewed\nan HTML page",
    {
      detail: msg(
        "{status, select, inProgress {Previewing an HTML page} completed {Previewed an HTML page} failed {Failed to preview an HTML page} declined {Declined to preview an HTML page} stopped {Stopped previewing an HTML page} other {Previewing an HTML page}}",
      ),
    },
  ],
  [
    "Render\nRendering\nRendered\nan HTML page",
    {
      detail: msg(
        "{status, select, inProgress {Rendering an HTML page} completed {Rendered an HTML page} failed {Failed to render an HTML page} declined {Declined to render an HTML page} stopped {Stopped rendering an HTML page} other {Rendering an HTML page}}",
      ),
    },
  ],
  [
    "Present\nPresenting\nPresented\ndeliverable files",
    {
      detail: msg(
        "{status, select, inProgress {Presenting deliverable files} completed {Presented deliverable files} failed {Failed to present deliverable files} declined {Declined to present deliverable files} stopped {Stopped presenting deliverable files} other {Presenting deliverable files}}",
      ),
    },
  ],
  [
    "Send\nSending\nSent\na message",
    {
      detail: msg(
        "{status, select, inProgress {Sending a message} completed {Sent a message} failed {Failed to send a message} declined {Declined to send a message} stopped {Stopped sending a message} other {Sending a message}}",
      ),
    },
  ],
  [
    "Check\nChecking\nChecked\nOffice status",
    {
      detail: msg(
        "{status, select, inProgress {Checking Office status} completed {Checked Office status} failed {Failed to check Office status} declined {Declined to check Office status} stopped {Stopped checking Office status} other {Checking Office status}}",
      ),
    },
  ],
  [
    "Navigate\nNavigating\nNavigated\nin Office",
    {
      detail: msg(
        "{status, select, inProgress {Navigating in Office} completed {Navigated in Office} failed {Failed to navigate in Office} declined {Declined to navigate in Office} stopped {Stopped navigating in Office} other {Navigating in Office}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nExcel workbook",
    {
      detail: msg(
        "{status, select, inProgress {Reading Excel workbook} completed {Read Excel workbook} failed {Failed to read Excel workbook} declined {Declined to read Excel workbook} stopped {Stopped reading Excel workbook} other {Reading Excel workbook}}",
      ),
    },
  ],
  [
    "Edit\nEditing\nEdited\nExcel workbook",
    {
      detail: msg(
        "{status, select, inProgress {Editing Excel workbook} completed {Edited Excel workbook} failed {Failed to edit Excel workbook} declined {Declined to edit Excel workbook} stopped {Stopped editing Excel workbook} other {Editing Excel workbook}}",
      ),
    },
  ],
  [
    "Review\nUpdating\nUpdated\nExcel comments",
    {
      detail: msg(
        "{status, select, inProgress {Updating Excel comments} completed {Updated Excel comments} failed {Failed to update Excel comments} declined {Declined to update Excel comments} stopped {Stopped updating Excel comments} other {Updating Excel comments}}",
      ),
    },
  ],
  [
    "Run\nRunning\nRan\nExcel script",
    {
      detail: msg(
        "{status, select, inProgress {Running Excel script} completed {Ran Excel script} failed {Failed to run Excel script} declined {Declined to run Excel script} stopped {Stopped running Excel script} other {Running Excel script}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nWord document",
    {
      detail: msg(
        "{status, select, inProgress {Reading Word document} completed {Read Word document} failed {Failed to read Word document} declined {Declined to read Word document} stopped {Stopped reading Word document} other {Reading Word document}}",
      ),
    },
  ],
  [
    "Edit\nEditing\nEdited\nWord document",
    {
      detail: msg(
        "{status, select, inProgress {Editing Word document} completed {Edited Word document} failed {Failed to edit Word document} declined {Declined to edit Word document} stopped {Stopped editing Word document} other {Editing Word document}}",
      ),
    },
  ],
  [
    "Review\nUpdating\nUpdated\nWord comments & changes",
    {
      detail: msg(
        "{status, select, inProgress {Updating Word comments & changes} completed {Updated Word comments & changes} failed {Failed to update Word comments & changes} declined {Declined to update Word comments & changes} stopped {Stopped updating Word comments & changes} other {Updating Word comments & changes}}",
      ),
    },
  ],
  [
    "Run\nRunning\nRan\nWord script",
    {
      detail: msg(
        "{status, select, inProgress {Running Word script} completed {Ran Word script} failed {Failed to run Word script} declined {Declined to run Word script} stopped {Stopped running Word script} other {Running Word script}}",
      ),
    },
  ],
  [
    "Read\nReading\nRead\nPowerPoint deck",
    {
      detail: msg(
        "{status, select, inProgress {Reading PowerPoint deck} completed {Read PowerPoint deck} failed {Failed to read PowerPoint deck} declined {Declined to read PowerPoint deck} stopped {Stopped reading PowerPoint deck} other {Reading PowerPoint deck}}",
      ),
    },
  ],
  [
    "Edit\nEditing\nEdited\nPowerPoint deck",
    {
      detail: msg(
        "{status, select, inProgress {Editing PowerPoint deck} completed {Edited PowerPoint deck} failed {Failed to edit PowerPoint deck} declined {Declined to edit PowerPoint deck} stopped {Stopped editing PowerPoint deck} other {Editing PowerPoint deck}}",
      ),
    },
  ],
  [
    "Run\nRunning\nRan\nPowerPoint script",
    {
      detail: msg(
        "{status, select, inProgress {Running PowerPoint script} completed {Ran PowerPoint script} failed {Failed to run PowerPoint script} declined {Declined to run PowerPoint script} stopped {Stopped running PowerPoint script} other {Running PowerPoint script}}",
      ),
    },
  ],
  [
    "Render\nRendering\nRendered\nOffice document preview",
    {
      detail: msg(
        "{status, select, inProgress {Rendering Office document preview} completed {Rendered Office document preview} failed {Failed to render Office document preview} declined {Declined to render Office document preview} stopped {Stopped rendering Office document preview} other {Rendering Office document preview}}",
      ),
    },
  ],
  [
    "Validate\nValidating\nValidated\nOffice document",
    {
      detail: msg(
        "{status, select, inProgress {Validating Office document} completed {Validated Office document} failed {Failed to validate Office document} declined {Declined to validate Office document} stopped {Stopped validating Office document} other {Validating Office document}}",
      ),
    },
  ],
  [
    "Check\nChecking\nChecked\nComputer Use status",
    {
      detail: msg(
        "{status, select, inProgress {Checking Computer Use status} completed {Checked Computer Use status} failed {Failed to check Computer Use status} declined {Declined to check Computer Use status} stopped {Stopped checking Computer Use status} other {Checking Computer Use status}}",
      ),
    },
  ],
  [
    "List\nListing\nListed\ndesktop windows",
    {
      detail: msg(
        "{status, select, inProgress {Listing desktop windows} completed {Listed desktop windows} failed {Failed to list desktop windows} declined {Declined to list desktop windows} stopped {Stopped listing desktop windows} other {Listing desktop windows}}",
      ),
    },
  ],
  [
    "Inspect\nInspecting\nInspected\ndesktop window",
    {
      detail: msg(
        "{status, select, inProgress {Inspecting desktop window} completed {Inspected desktop window} failed {Failed to inspect desktop window} declined {Declined to inspect desktop window} stopped {Stopped inspecting desktop window} other {Inspecting desktop window}}",
      ),
    },
  ],
  [
    "Interact with\nInteracting with\nInteracted with\ndesktop app",
    {
      detail: msg(
        "{status, select, inProgress {Interacting with desktop app} completed {Interacted with desktop app} failed {Failed to interact with desktop app} declined {Declined to interact with desktop app} stopped {Stopped interacting with desktop app} other {Interacting with desktop app}}",
      ),
    },
  ],
  [
    "Run\nRunning\nRan\ndesktop actions",
    {
      detail: msg(
        "{status, select, inProgress {Running desktop actions} completed {Ran desktop actions} failed {Failed to run desktop actions} declined {Declined to run desktop actions} stopped {Stopped running desktop actions} other {Running desktop actions}}",
      ),
    },
  ],
  [
    "Wait for\nWaiting for\nWaited for\ndesktop condition",
    {
      detail: msg(
        "{status, select, inProgress {Waiting for desktop condition} completed {Waited for desktop condition} failed {Failed to wait for desktop condition} declined {Declined to wait for desktop condition} stopped {Stopped waiting for desktop condition} other {Waiting for desktop condition}}",
      ),
    },
  ],
  [
    "Manage\nManaging\nManaged\ndesktop app",
    {
      detail: msg(
        "{status, select, inProgress {Managing desktop app} completed {Managed desktop app} failed {Failed to manage desktop app} declined {Declined to manage desktop app} stopped {Stopped managing desktop app} other {Managing desktop app}}",
      ),
    },
  ],
  [
    "Release\nReleasing\nReleased\ndesktop control",
    {
      detail: msg(
        "{status, select, inProgress {Releasing desktop control} completed {Released desktop control} failed {Failed to release desktop control} declined {Declined to release desktop control} stopped {Stopped releasing desktop control} other {Releasing desktop control}}",
      ),
    },
  ],
]);
