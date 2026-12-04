import React from 'react';
import * as T from '@radix-ui/react-tooltip';

export default function Tooltip({ children, content, side = 'top', align = 'center', delayDuration = 300 }) {
  if (!content) return children;
  return (
    <T.Provider delayDuration={delayDuration}>
      <T.Root>
        <T.Trigger asChild>{children}</T.Trigger>
        <T.Portal>
          <T.Content className="ui-tooltip" side={side} align={align} sideOffset={6}>
            {content}
            <T.Arrow className="ui-tooltip-arrow" />
          </T.Content>
        </T.Portal>
      </T.Root>
    </T.Provider>
  );
}
