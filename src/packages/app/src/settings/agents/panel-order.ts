/** A panel block's rows, moved by a drag: the dragged row takes the place of
 * the row it was dropped on. `order` may keep ids the panel does not show
 * (a row from a failed read), so their places survive; `visible` lists the
 * ids the account shows, in order. Returns `order` unchanged when either id
 * is not there. */
export function moveRowToTarget(
  order: string[],
  visible: string[],
  id: string,
  target: string,
): string[] {
  if (
    id === target ||
    !visible.includes(id) ||
    !visible.includes(target) ||
    !order.includes(id) ||
    !order.includes(target)
  )
    return order;
  const from = order.indexOf(id);
  const landed = order.indexOf(target);
  const next = order.filter((key) => key !== id);
  // Coming from above, the target's place is one slot later once the row is
  // out of the list; coming from below, it is where the target sits.
  const at = next.indexOf(target) + (from < landed ? 1 : 0);
  next.splice(at, 0, id);
  return next;
}
