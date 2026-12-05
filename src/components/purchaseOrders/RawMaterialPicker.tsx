"use client";

import { useId, useState } from "react";

export type PickerMaterial = { id: string; name: string; unit: string | null };

/**
 * Optional raw material for a PO line: type to search, pick a name from the
 * list. Blank = a free-text line. Choosing one calls onChange with it (the
 * form fills description and unit); clearing calls onChange(null).
 */
export function RawMaterialPicker({
  materials,
  value,
  onChange,
  disabled,
  lineNumber,
  className,
}: {
  materials: PickerMaterial[];
  value: string;
  onChange: (m: PickerMaterial | null) => void;
  disabled?: boolean;
  lineNumber: number;
  className?: string;
}) {
  const listId = useId();
  const selected = materials.find((m) => m.id === value) ?? null;
  const [text, setText] = useState(selected?.name ?? "");
  // When the chosen material changes from outside (list loaded, draft reset), show its name.
  const [shownFor, setShownFor] = useState(selected?.name ?? "");
  if ((selected?.name ?? "") !== shownFor) {
    setShownFor(selected?.name ?? "");
    setText(selected?.name ?? "");
  }

  const handle = (next: string) => {
    setText(next);
    if (next.trim() === "") {
      if (value) onChange(null);
      return;
    }
    const match = materials.find((m) => m.name.toLowerCase() === next.trim().toLowerCase());
    if (match && match.id !== value) onChange(match);
  };

  return (
    <>
      <input
        type="search"
        list={listId}
        value={text}
        onChange={(e) => handle(e.target.value)}
        onBlur={() => setText(selected?.name ?? "")}
        disabled={disabled}
        placeholder="None"
        aria-label={`Line ${lineNumber} raw material`}
        className={className}
      />
      <datalist id={listId}>
        {materials.map((m) => (
          <option key={m.id} value={m.name}>
            {m.unit ? `${m.name} (${m.unit})` : m.name}
          </option>
        ))}
      </datalist>
    </>
  );
}
