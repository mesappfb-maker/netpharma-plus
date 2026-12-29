import type {
  InputHTMLAttributes,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

interface BaseFieldProps {
  id: string;
  name: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
}

export interface TextFieldProps
  extends BaseFieldProps,
    Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "name"> {
  kind?: "input";
}

export interface TextareaFieldProps
  extends BaseFieldProps,
    Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id" | "name"> {
  kind: "textarea";
}

export interface SelectFieldOption {
  value: string;
  label: string;
}

export interface SelectFieldProps
  extends BaseFieldProps,
    Omit<SelectHTMLAttributes<HTMLSelectElement>, "id" | "name" | "children"> {
  kind: "select";
  options: readonly SelectFieldOption[];
  placeholder?: string;
}

export type FieldProps = TextFieldProps | TextareaFieldProps | SelectFieldProps;

export function Field(props: FieldProps) {
  const { id, label, hint, error, required = false } = props;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  const invalid = Boolean(error);

  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required ? (
          <span className="field__required" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>

      {props.kind === "textarea" ? (
        <TextareaControl
          {...props}
          describedBy={describedBy}
          invalid={invalid}
        />
      ) : props.kind === "select" ? (
        <SelectControl {...props} describedBy={describedBy} invalid={invalid} />
      ) : (
        <InputControl {...props} describedBy={describedBy} invalid={invalid} />
      )}

      {hint ? (
        <p className="field__hint" id={hintId}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="field__error" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function InputControl(props: TextFieldProps & { describedBy?: string; invalid: boolean }) {
  const {
    kind: _kind,
    id,
    label: _label,
    hint: _hint,
    error: _error,
    describedBy,
    invalid,
    required,
    ...inputProps
  } = props;
  return (
    <input
      {...inputProps}
      id={id}
      required={required}
      aria-required={required || undefined}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
    />
  );
}

function TextareaControl(
  props: TextareaFieldProps & { describedBy?: string; invalid: boolean }
) {
  const {
    kind: _kind,
    id,
    label: _label,
    hint: _hint,
    error: _error,
    describedBy,
    invalid,
    required,
    ...textareaProps
  } = props;
  return (
    <textarea
      {...textareaProps}
      id={id}
      required={required}
      aria-required={required || undefined}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
    />
  );
}

function SelectControl(props: SelectFieldProps & { describedBy?: string; invalid: boolean }) {
  const {
    kind: _kind,
    options,
    placeholder,
    id,
    label: _label,
    hint: _hint,
    error: _error,
    describedBy,
    invalid,
    required,
    ...selectProps
  } = props;
  return (
    <select
      {...selectProps}
      id={id}
      required={required}
      aria-required={required || undefined}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
    >
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
