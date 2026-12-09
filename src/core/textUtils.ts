/**
 * Workaround for a VS Code CommentThreadHeader bug where `thread.label` runs through
 * `strings.escape` (`&`, `<`, `>`) before being rendered as plain text, causing literal
 * `&amp;`, `&lt;`, `&gt;` entities in the card header.
 */
export function sanitizeCommentThreadLabel(label: string): string {
  return label
    .replace(/<->/g, '↔')
    .replace(/->/g, '→')
    .replace(/<-/g, '←')
    .replace(/&/g, '+')
    .replace(/</g, '‹')
    .replace(/>/g, '›');
}
