import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { motion, AnimatePresence } from 'framer-motion';

export default function SuccessModal({
  open, icon = '💾', iconBg = '#DBEAFE', title = 'Successful Changes',
  children, onClose, btnLabel = 'Okay', btnColor = '#2563EB',
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(v) => { if (!v) onClose?.(); }}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                className="success-modal-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              />
            </Dialog.Overlay>
            {/* Radix renders Overlay and Content as siblings inside the portal (not
                nested), so centering has to live on this wrapper, not the overlay. */}
            <div className="success-modal-center">
              <Dialog.Content asChild>
                <motion.div
                  className="success-modal"
                  initial={{ opacity: 0, scale: 0.92 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.92 }}
                  transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
                >
                  <Dialog.Close className="success-modal-close" aria-label="Close">×</Dialog.Close>
                  <div className="success-modal-icon" style={{ background: iconBg }}>{icon}</div>
                  <Dialog.Title className="success-modal-title">{title}</Dialog.Title>
                  {children && <div className="success-modal-body">{children}</div>}
                  <button
                    type="button"
                    onClick={onClose}
                    className="success-modal-btn"
                    style={{ background: btnColor }}
                  >
                    {btnLabel}
                  </button>
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
