import { createRoot } from 'react-dom/client';
import { Dashboard } from '@grocery/dashboard';

const root = document.getElementById('root');
if (root) createRoot(root).render(<Dashboard role="admin" />);
