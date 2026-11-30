import { EmptyState } from '../components/EmptyState';

export function Studio() {
  return (
    <EmptyState
      title="Studio"
      line="Frame-exact 4K60 renders for Visible Sound. Nothing is exported unless the licence ledger allows it."
      upcoming={[
        { what: 'Library + licence ledger', phase: 'P5' },
        { what: 'Offline analysis timeline (sections, drop)', phase: 'P4' },
        { what: 'Art director - 3 proposals', phase: 'P5' },
        { what: 'Render queue, 4K60 10-bit, sync check', phase: 'P4' },
        { what: 'Shorts, thumbnails, chapters, 1-hour mixes', phase: 'P5' },
      ]}
    />
  );
}
