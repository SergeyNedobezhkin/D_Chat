let locks = 0;
let originalOverflow = "";

/** A drawer and a dialog may overlap; only the last release unlocks the page. */
export function lockBodyScroll(): () => void {
  if (locks === 0) {
    originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) document.body.style.overflow = originalOverflow;
  };
}
