"use client";

import { InputHTMLAttributes, useId } from "react";
import { IconType } from "react-icons";

export type InputAppearance = "default" | "refined";

interface FormInputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  icon?: IconType;
  error?: string;
  /**
   * "refined" is the sign-in design: taller, squarer, no leading icon
   * gutter, larger label. "default" is unchanged for every other caller.
   */
  appearance?: InputAppearance;
}

/** Shared by FormInput and PasswordInput so the two can never drift apart. */
export function inputStyles(appearance: InputAppearance, hasError: boolean) {
  if (appearance === "refined") {
    return {
      wrapper: "space-y-2",
      label: "block text-[15px] font-medium text-[#0f1f44] sm:text-base dark:text-slate-200",
      field: `flex h-12 items-center overflow-hidden rounded-lg border bg-white transition-[border-color,box-shadow] duration-150 sm:h-[54px] dark:bg-[#0b1530] ${
        hasError
          ? "border-red-500 ring-[3px] ring-red-500/15"
          : "border-[#d6dce7] hover:border-[#b9c3d4] focus-within:border-[#1a68d4] focus-within:shadow-[0_0_0_3px_rgba(26,104,212,0.16)] dark:border-slate-700 dark:hover:border-slate-600 dark:focus-within:border-[#5b9bff] dark:focus-within:shadow-[0_0_0_3px_rgba(91,155,255,0.2)]"
      }`,
      input:
        "min-w-0 flex-1 bg-transparent px-4 text-[15px] text-[#0f1f44] outline-none placeholder:text-[#8b95a8] focus-visible:outline-none autofill:shadow-[inset_0_0_0_1000px_#fff] dark:text-white dark:placeholder:text-slate-500 dark:autofill:shadow-[inset_0_0_0_1000px_#0b1530] dark:autofill:[-webkit-text-fill-color:#fff] sm:px-5",
      error: "text-sm text-red-600 dark:text-red-400",
    };
  }
  return {
    wrapper: "space-y-1.5",
    label: "block text-sm font-medium text-slate-700 dark:text-slate-300",
    // Focus colour comes from AuthLayout's --auth-focus; teal elsewhere.
    field: `flex items-center overflow-hidden rounded-xl border bg-white transition-all duration-200 ${
      hasError
        ? "border-red-500 focus-within:ring-2 focus-within:ring-red-500"
        : "border-slate-200 focus-within:border-[color:var(--auth-focus,#14b8a6)] focus-within:ring-1 focus-within:ring-[color:var(--auth-focus,#14b8a6)]"
    } dark:border-slate-700 dark:bg-slate-900`,
    input:
      "min-w-0 flex-1 bg-transparent dark:bg-slate-900 px-3 py-3 focus-visible:outline-none autofill:shadow-[inset_0_0_0_1000px_#fff] dark:autofill:shadow-[inset_0_0_0_1000px_#0f172a] dark:autofill:[-webkit-text-fill-color:#fff] text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-white",
    error: "text-sm text-red-500",
  };
}

export default function FormInput({
  label,
  icon: Icon,
  error,
  appearance = "default",
  className = "",
  id,
  ...props
}: FormInputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  const styles = inputStyles(appearance, Boolean(error));

  return (
    <div className={styles.wrapper}>
      <label htmlFor={inputId} className={styles.label}>
        {label}
      </label>

      <div className={styles.field}>
        {Icon && <Icon className="ml-4 shrink-0 text-slate-500 dark:text-slate-500" />}

        <input
          {...props}
          id={inputId}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : props["aria-describedby"]}
          className={`${styles.input} ${className}`}
        />
      </div>

      {error && (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
