/**
 * The one inline form error: red text under the field, linked to it. Put
 * {...fieldErrorProps(id, error)} on the input and <FieldError id={id} ... />
 * after it.
 */
export const fieldErrorId = (fieldId: string) => `${fieldId}-error`;

export function fieldErrorProps(fieldId: string, error: string | null | undefined) {
  return error ? { "aria-invalid": true as const, "aria-describedby": fieldErrorId(fieldId) } : {};
}

export function FieldError({ id, message }: { id: string; message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p id={fieldErrorId(id)} className="mt-1 text-xs text-danger-700" data-testid="field-error">
      {message}
    </p>
  );
}
