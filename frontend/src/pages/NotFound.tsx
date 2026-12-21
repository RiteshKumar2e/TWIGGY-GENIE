import { Link } from 'react-router-dom';
import { Button, EmptyState } from '../components/ui';

export function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center bg-surface">
      <EmptyState title="This page isn't on the menu" action={<Link to="/"><Button>Go home</Button></Link>}>The link may be broken or the page may have moved.</EmptyState>
    </div>
  );
}
