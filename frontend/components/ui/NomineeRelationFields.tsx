'use client';

import React, { useEffect, useState } from 'react';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import {
  NOMINEE_RELATION_OPTIONS,
  OTHER_RELATION_VALUE,
  isKnownRelation,
} from '@/lib/nominee-relations';

interface NomineeRelationFieldsProps {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  error?: string;
}

/**
 * Nominee relation picker: a dropdown of standard relations plus an "Others"
 * option that reveals a free-text field. The parent only stores the final
 * relation string, so existing records with custom relations keep working.
 */
export function NomineeRelationFields({
  label = 'Relation with Applicant',
  value,
  onChange,
  required = false,
  error,
}: NomineeRelationFieldsProps) {
  const [isOther, setIsOther] = useState<boolean>(
    !!value && !isKnownRelation(value)
  );

  useEffect(() => {
    if (!value) return;
    setIsOther(!isKnownRelation(value));
  }, [value]);

  const selectValue = isOther
    ? OTHER_RELATION_VALUE
    : isKnownRelation(value)
      ? value
      : '';

  return (
    <div className="space-y-3">
      <Select
        label={label}
        required={required}
        value={selectValue}
        options={NOMINEE_RELATION_OPTIONS}
        onChange={(e) => {
          const selected = e.target.value;
          if (selected === OTHER_RELATION_VALUE) {
            setIsOther(true);
            onChange('');
          } else {
            setIsOther(false);
            onChange(selected);
          }
        }}
        error={isOther ? undefined : error}
      />
      {isOther && (
        <Input
          label="Custom relation"
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Type the relation name"
          error={error}
        />
      )}
    </div>
  );
}
