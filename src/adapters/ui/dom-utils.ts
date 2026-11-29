const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

export function escapeHtml(value: unknown): string {
  return String(value == null ? '' : value).replace(
    /[&<>"]/g,
    (char) => HTML_ESCAPE_MAP[char] ?? char,
  );
}

export function requireElement<T extends Element>(root: Document | Element, id: string): T {
  const el = root instanceof Document ? root.getElementById(id) : root.querySelector(`#${id}`);
  if (!el) {
    throw new Error(`Required DOM element #${id} not found.`);
  }
  return el as T;
}

export function armConfirmButton(button: HTMLElement, timeoutMs = 3000): boolean {
  if (button.dataset.armed === '1') {
    delete button.dataset.armed;
    if (button.dataset.orig !== undefined) {
      button.textContent = button.dataset.orig;
      delete button.dataset.orig;
    }
    return true;
  }
  button.dataset.armed = '1';
  button.dataset.orig = button.textContent ?? '';
  button.textContent = 'Click again to confirm';
  window.setTimeout(() => {
    if (button.isConnected && button.dataset.armed === '1') {
      delete button.dataset.armed;
      button.textContent = button.dataset.orig ?? '';
      delete button.dataset.orig;
    }
  }, timeoutMs);
  return false;
}
