import type { CSSProperties } from 'react';

const link: CSSProperties = {
  color: '#425d4d', display: 'inline-flex', alignItems: 'center', minHeight: 28,
  font: '650 12px system-ui, sans-serif', textUnderlineOffset: 3,
};

export function StaffLinks() {
  return <nav aria-label="Staff dashboards" style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
    <a href="/admin/" style={link}>Admin Dashboard</a>
    <a href="/shop/" style={link}>Shop Owner Dashboard</a>
  </nav>;
}
