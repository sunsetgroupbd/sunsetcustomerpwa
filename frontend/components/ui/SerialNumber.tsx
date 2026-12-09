export function SerialHeading() {
  return <th scope="col" className="w-12 px-2 py-2 text-center" aria-label="Serial number">#</th>;
}

export function SerialCell({ number }: { number: number }) {
  return <td className="px-2 py-2 text-center font-mono font-semibold text-slate-600">{number}</td>;
}

export function SerialNumber({ number }: { number: number }) {
  return (
    <span className="inline-flex shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
      <span className="sr-only">Serial number </span>{number}
    </span>
  );
}
