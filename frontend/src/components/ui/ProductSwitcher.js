import React, { useCallback } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { motion, AnimatePresence } from 'framer-motion';
import clsx from 'clsx';
import { PRODUCT_LIST, getProduct } from '../../utils/productWorkspace';

export default function ProductSwitcher({
  productId = 'gam',
  onChange,
  compact = false,
  allowedProductIds = null,
}) {
  const active = getProduct(productId);
  const products = Array.isArray(allowedProductIds) && allowedProductIds.length
    ? PRODUCT_LIST.filter((p) => allowedProductIds.includes(p.id))
    : PRODUCT_LIST;

  const pick = useCallback((id) => {
    if (id !== productId && typeof onChange === 'function') onChange(id);
  }, [onChange, productId]);

  if (compact) {
    return (
      <div className={clsx('product-switcher', 'product-switcher--compact', `product-switcher--${productId}`)} title={active.fullLabel}>
        <span className="product-switcher-badge" aria-hidden>{active.badge || active.label.slice(0, 1)}</span>
      </div>
    );
  }

  return (
    <DropdownMenu.Root>
      <div className={clsx('product-switcher', `product-switcher--${productId}`)}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="product-switcher-trigger"
            aria-label={`Product: ${active.fullLabel}. Change product`}
          >
            <span className="product-switcher-current">
              <span className="product-switcher-badge" aria-hidden>{active.badge || active.label.slice(0, 1)}</span>
              <span className="product-switcher-text">
                <span className="product-switcher-label">{active.label}</span>
                <span className="product-switcher-desc">{active.shortDesc}</span>
              </span>
            </span>
            <span className="product-switcher-caret" aria-hidden>▾</span>
          </button>
        </DropdownMenu.Trigger>

        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="product-switcher-menu"
            sideOffset={4}
            align="start"
            asChild
          >
            <motion.ul
              role="listbox"
              aria-label="Select product"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
            >
              {products.map((p) => {
                const selected = p.id === productId;
                return (
                  <DropdownMenu.Item key={p.id} asChild onSelect={() => pick(p.id)}>
                    <li role="option" aria-selected={selected}>
                      <button
                        type="button"
                        className={clsx('product-switcher-option', `product-switcher-option--${p.id}`, selected && 'is-selected')}
                      >
                        <span className="product-switcher-badge" aria-hidden>{p.badge || p.label.slice(0, 1)}</span>
                        <span className="product-switcher-text">
                          <span className="product-switcher-label">{p.fullLabel}</span>
                          <span className="product-switcher-desc">{p.shortDesc}</span>
                        </span>
                      </button>
                    </li>
                  </DropdownMenu.Item>
                );
              })}
            </motion.ul>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </div>
    </DropdownMenu.Root>
  );
}
