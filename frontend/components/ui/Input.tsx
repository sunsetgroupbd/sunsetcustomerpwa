'use client';

import React, { useState } from 'react';
import { Icons } from './Icons';
import { DateInput } from './DateInput';
import { blockNonNumericKeys } from '@/lib/input-filters';

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  helperText?: string;
  required?: boolean;
  /** Removes characters the field must not contain, while typing or pasting. */
  sanitize?: (value: string) => string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, helperText, required, className = '', id, type, sanitize, onChange, onKeyDown, onWheel, ...props }, ref) => {
    const [showPassword, setShowPassword] = useState(false);
    const inputId = id || (label ? label.toLowerCase().replace(/\s+/g, '-') : undefined);
    const isPassword = type === 'password';
    const effectiveType = isPassword ? (showPassword ? 'text' : 'password') : type;
    // Number boxes never accept e, +, - (and no decimal point when step is 1).
    const wholeNumbersOnly = type === 'number' && String(props.step ?? '') === '1';

    const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
      if (sanitize) {
        const clean = sanitize(event.target.value);
        if (clean !== event.target.value) event.target.value = clean;
      }
      onChange?.(event);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (type === 'number') blockNonNumericKeys(event, wholeNumbersOnly);
      onKeyDown?.(event);
    };

    // Scrolling the page over a focused number box would change its value.
    // React wheel listeners are passive, so leave the box instead of preventDefault.
    const handleWheel = (event: React.WheelEvent<HTMLInputElement>) => {
      if (type === 'number' && document.activeElement === event.currentTarget) event.currentTarget.blur();
      onWheel?.(event);
    };

    return (
      <div className="w-full space-y-1.5">
        {label && (
          <label htmlFor={inputId} className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
            {label} {required && <span className="text-rose-500">*</span>}
          </label>
        )}
        <div className="relative">
          {type === 'date' ? (
            <DateInput
              ref={ref}
              id={inputId}
              {...props}
              value={props.value == null ? '' : String(props.value)}
              onChange={onChange}
              className={`w-full px-3.5 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 bg-white text-slate-900 border rounded-lg text-sm transition-all placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/30 focus:border-[#006B3E] ${
                error ? 'border-rose-400 focus:ring-rose-200 focus:border-rose-500' : 'border-slate-300'
              } ${className}`}
            />
          ) : (
          <input
            ref={ref}
            id={inputId}
            type={effectiveType}
            className={`w-full px-3.5 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 bg-white text-slate-900 border rounded-lg text-sm transition-all placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#006B3E]/30 focus:border-[#006B3E] ${
              isPassword ? 'pr-11' : ''
            } ${
              error ? 'border-rose-400 focus:ring-rose-200 focus:border-rose-500' : 'border-slate-300'
            } ${className}`}
            {...props}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onWheel={handleWheel}
          />
          )}
          {isPassword && (
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none p-1 transition-colors"
              tabIndex={-1}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? (
                <Icons.EyeOff className="w-4 h-4 text-slate-500" size={16} />
              ) : (
                <Icons.Eye className="w-4 h-4 text-slate-400" size={16} />
              )}
            </button>
          )}
        </div>
        {error && <p className="text-xs text-rose-600 font-medium">{error}</p>}
        {helperText && !error && <p className="text-xs text-slate-500">{helperText}</p>}
      </div>
    );
  }
);

Input.displayName = 'Input';
