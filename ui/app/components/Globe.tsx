import React, { Component, Suspense, lazy, useState } from 'react';
import type { GlobeProps } from './globe-shared';
import { hasWebGL } from './globe-shared';

const Globe3D = lazy(() => import('./Globe3D'));
const Globe2D = lazy(() => import('./Globe2D'));

/** A lost or refused graphics context falls back to the flat globe and leaves the rest of the page alone. */
class Fallback extends Component<React.PropsWithChildren<{ flat: React.ReactNode }>, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.flat : this.props.children;
  }
}

export const Globe = (props: GlobeProps) => {
  const [webgl] = useState(hasWebGL);
  const flat = <Globe2D {...props} />;
  return (
    <Suspense fallback={<div className="globe globe-loading">Loading the globe</div>}>
      {webgl ? <Fallback flat={flat}><Globe3D {...props} /></Fallback> : flat}
    </Suspense>
  );
};
