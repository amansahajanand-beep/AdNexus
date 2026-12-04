import React from 'react';
import { motion } from 'framer-motion';
import clsx from 'clsx';

export default function Button({
  variant = 'primary',
  type = 'button',
  loading = false,
  disabled = false,
  icon = null,
  children,
  className = '',
  ...rest
}) {
  return (
    <motion.button
      type={type}
      className={clsx('ui-btn', `ui-btn-${variant}`, className)}
      disabled={disabled || loading}
      whileTap={!disabled && !loading ? { scale: 0.97 } : undefined}
      transition={{ duration: 0.1 }}
      {...rest}
    >
      {loading ? <span className="ui-btn-spinner" /> : icon}
      {children}
    </motion.button>
  );
}
