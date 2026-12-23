"use client";

import { useId, useState, InputHTMLAttributes } from "react";
import { FaEye, FaEyeSlash, FaLock } from "react-icons/fa";
import { Eye, EyeOff } from "lucide-react";

import { inputStyles, type InputAppearance } from "./FormInput";

interface PasswordInputProps
  extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  /** See FormInput. "refined" also drops the leading lock icon. */
  appearance?: InputAppearance;
}

export default function PasswordInput({
  label,
  error,
  appearance = "default",
  className = "",
  id,
  ...props
}: PasswordInputProps) {
  const [showPassword, setShowPassword] = useState(false);
  const autoId = useId();
  const inputId = id ?? autoId;
  const errorId = `${inputId}-error`;
  const styles = inputStyles(appearance, Boolean(error));
  const refined = appearance === "refined";

  return (
    <div className={styles.wrapper}>
      <label htmlFor={inputId} className={styles.label}>
        {label}
      </label>

      <div className={styles.field}>
        {!refined && <FaLock className="ml-4 shrink-0 text-slate-500 dark:text-slate-500" />}

        <input
          {...props}
          id={inputId}
          type={showPassword ? "text" : "password"}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : props["aria-describedby"]}
          className={`${styles.input} ${className}`}
        />

        <button
          type="button"
          onClick={() => setShowPassword((prev) => !prev)}
          aria-label={showPassword ? "Hide password" : "Show password"}
          aria-pressed={showPassword}
          className={
            refined
              ? "mr-2 flex h-9 w-9 items-center justify-center rounded-md text-[#1d2a47] transition hover:bg-slate-100 hover:text-[#1a68d4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a68d4]/40 sm:mr-3 dark:text-slate-300 dark:hover:bg-white/5 dark:hover:text-[#7cb0ff]"
              : "mr-4 text-slate-500 transition hover:text-[color:var(--auth-focus,#0d9488)]"
          }
        >
          {refined ? (
            showPassword ? <EyeOff className="h-5 w-5" strokeWidth={1.8} /> : <Eye className="h-5 w-5" strokeWidth={1.8} />
          ) : showPassword ? (
            <FaEyeSlash />
          ) : (
            <FaEye />
          )}
        </button>
      </div>

      {error && (
        <p id={errorId} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
