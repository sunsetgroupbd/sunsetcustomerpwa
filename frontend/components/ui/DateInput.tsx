'use client';

import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Icons } from './Icons';

/**
 * Date box that always shows Bangladesh style dd/mm/yyyy, whatever the browser
 * or phone language is. The value going in and out stays yyyy-mm-dd (what the
 * API stores), so callers use it exactly like <input type="date">.
 *
 * Typing: digits only, slashes are added automatically (e.g. 05032024 -> 05/03/2024).
 * Calendar: the icon on the right opens the device's own date picker.
 */

const pad = (n: number) => String(n).padStart(2, '0');

/** yyyy-mm-dd -> dd/mm/yyyy ('' when empty or not a date). */
export const isoToBd = (iso?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/** dd/mm/yyyy -> yyyy-mm-dd, or null when incomplete or not a real date. */
export const bdToIso = (text: string) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(year, month, 0).getDate();
  if (day > daysInMonth) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
};

/** Keeps digits and inserts the slashes: "0503202" -> "05/03/202". */
const maskTyping = (raw: string) => {
  const digits = raw.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
};

/** Minimal change event, so existing `(e) => set(e.target.value)` handlers keep working. */
const changeEvent = (value: string) =>
  ({ target: { value }, currentTarget: { value } }) as unknown as React.ChangeEvent<HTMLInputElement>;

export interface DateInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'defaultValue' | 'onChange'> {
  value?: string | null;
  onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void;
  /** Shown under the box when the typed date is not valid. Default true. */
  showError?: boolean;
  /** Classes for the outer wrapper (width in flex rows). Default w-full. */
  wrapperClassName?: string;
}

export const DateInput = React.forwardRef<HTMLInputElement, DateInputProps>(
  ({ value, onChange, onBlur, min, max, disabled, readOnly, className = '', showError = true, wrapperClassName = 'w-full', ...props }, ref) => {
    const iso = value || '';
    const [text, setText] = useState(isoToBd(iso));
    const [invalid, setInvalid] = useState(false);
    const lastEmitted = useRef(iso);
    const pickerRef = useRef<HTMLInputElement>(null);
    const textRef = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => textRef.current as HTMLInputElement);

    // A half-typed or impossible date blocks form submit, like a native date box.
    useEffect(() => {
      textRef.current?.setCustomValidity(text && !bdToIso(text) ? 'Enter a valid date as dd/mm/yyyy.' : '');
    }, [text]);

    // A new value from outside (draft loaded, date auto-filled) replaces the text.
    useEffect(() => {
      if (iso !== lastEmitted.current) {
        lastEmitted.current = iso;
        setText(isoToBd(iso));
        setInvalid(false);
      }
    }, [iso]);

    const emit = (next: string) => {
      if (next === lastEmitted.current) return;
      lastEmitted.current = next;
      onChange?.(changeEvent(next));
    };

    const handleType = (event: React.ChangeEvent<HTMLInputElement>) => {
      const masked = maskTyping(event.target.value);
      setText(masked);
      if (!masked) {
        setInvalid(false);
        emit('');
        return;
      }
      const parsed = bdToIso(masked);
      if (parsed) {
        setInvalid(false);
        emit(parsed);
      } else if (masked.length === 10) {
        setInvalid(true);
        emit('');
      } else {
        // Still typing: the old value no longer matches what is on screen.
        emit('');
      }
    };

    const handleBlur = (event: React.FocusEvent<HTMLInputElement>) => {
      if (text && !bdToIso(text)) setInvalid(true);
      onBlur?.(event);
    };

    const handlePick = (event: React.ChangeEvent<HTMLInputElement>) => {
      const picked = event.target.value;
      setText(isoToBd(picked));
      setInvalid(false);
      emit(picked);
    };

    const openPicker = () => {
      const picker = pickerRef.current;
      if (!picker) return;
      try {
        picker.showPicker();
      } catch {
        picker.focus();
      }
    };

    const locked = disabled || readOnly;

    return (
      <>
        <div className={`relative ${wrapperClassName}`}>
          <input
            ref={textRef}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="dd/mm/yyyy"
            maxLength={10}
            value={text}
            onChange={handleType}
            onBlur={handleBlur}
            disabled={disabled}
            readOnly={readOnly}
            aria-invalid={invalid || undefined}
            className={`pr-9 ${className}`}
            {...props}
          />
          {!locked && (
            <span className="absolute inset-y-0 right-0 flex w-9 items-center justify-center">
              <Icons.Calendar className="pointer-events-none h-4 w-4 text-slate-400" aria-hidden />
              {/* The device's own date picker sits invisibly on top of the icon. */}
              <input
                ref={pickerRef}
                type="date"
                tabIndex={-1}
                aria-label="Open calendar"
                value={iso}
                min={min}
                max={max}
                onChange={handlePick}
                onClick={openPicker}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </span>
          )}
        </div>
        {showError && invalid && (
          <p className="mt-1 text-xs font-medium text-rose-600">Enter a valid date as dd/mm/yyyy.</p>
        )}
      </>
    );
  }
);

DateInput.displayName = 'DateInput';
