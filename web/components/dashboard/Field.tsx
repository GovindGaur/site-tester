'use client';

// Labelled full-width input, shared by the Google Sheets and Alerts forms.
// Was gsField() in public/dashboard.html.

/**
 * The panel surface every free-text field in these panels sits on. Spread it
 * and add whatever sizing that particular field needs — it exists so the boxes
 * cannot drift apart, not to describe a whole control.
 */
export const FIELD_SURFACE: React.CSSProperties = {
  background: 'var(--panel2)',
  border: '1px solid var(--line)',
  borderRadius: 8,
  color: 'var(--text)',
};

export function Field({
  id,
  label,
  placeholder,
  value,
  onChange,
}: {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label
      className="chk"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 4,
        marginBottom: 10,
      }}
    >
      {label}
      <input
        type="text"
        id={id}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: '100%' }}
      />
    </label>
  );
}

/** The uppercase muted headings the panels use to separate their sections. */
export function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3
      style={{
        fontSize: 13,
        textTransform: 'uppercase',
        letterSpacing: '.04em',
        color: 'var(--muted)',
        margin: '22px 0 6px',
      }}
    >
      {children}
    </h3>
  );
}

/** Select the field's text and put it on the clipboard, reporting either way. */
export async function copyText(
  text: string,
  input: HTMLInputElement | null,
  toast: (msg: string, ok?: boolean) => void,
  what: string
) {
  if (input) input.select();
  try {
    await navigator.clipboard.writeText(text);
    toast(what + ' copied.', true);
  } catch {
    // The clipboard API needs a secure context; the text is selected either way.
    toast('Press Ctrl+C to copy the selected ' + what.toLowerCase() + '.');
  }
}
