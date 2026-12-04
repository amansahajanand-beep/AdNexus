import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { motion, AnimatePresence } from 'framer-motion';
import clsx from 'clsx';

export default function Modal({ open, title, onClose, footer, children, width = 480, className = '' }) {
  return (
    <Dialog.Root open={open} onOpenChange={(v) => { if (!v) onClose?.(); }}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                className="ui-modal-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              />
            </Dialog.Overlay>
            {/* Radix renders Overlay and Content as siblings inside the portal (not nested),
                so centering has to live on this wrapper, not on .ui-modal-overlay. */}
            <div className="ui-modal-center">
              <Dialog.Content asChild>
                <motion.div
                  className={clsx('ui-modal', className)}
                  style={{ maxWidth: `min(${width}px, calc(100vw - 24px))` }}
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
                >
                  <div className="ui-modal-head">
                    <Dialog.Title className="ui-modal-title">{title}</Dialog.Title>
                    <Dialog.Close className="ui-modal-close" aria-label="Close">×</Dialog.Close>
                  </div>
                  <div className="ui-modal-body">{children}</div>
                  {footer && <div className="ui-modal-foot">{footer}</div>}
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
