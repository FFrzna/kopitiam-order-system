const PICKUP_TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const STATUS_TRANSITIONS = Object.freeze({
  PREPARING: 'READY',
  READY: 'COMPLETED',
  COMPLETED: null,
});

/**
 * Validate order items and HH:MM pickup time.
 * @param {object} input
 * @param {Array} input.items
 * @param {string} input.pickupTime
 * @returns {{ valid: boolean, error?: string }}
 */
function validateOrderInput({ items, pickupTime } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      valid: false,
      error: 'Order must contain a non-empty array of items.',
    };
  }

  if (typeof pickupTime !== 'string' || !PICKUP_TIME_REGEX.test(pickupTime)) {
    return {
      valid: false,
      error: 'pickupTime must be a valid 24-hour time in HH:MM format.',
    };
  }

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== 'object') {
      return {
        valid: false,
        error: `Item at index ${i} must be an object.`,
      };
    }

    const itemId = item.menuItemId ?? item.menu_item_id ?? item.id;
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return {
        valid: false,
        error: `Item at index ${i} must have a valid positive integer menuItemId.`,
      };
    }

    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50) {
      return {
        valid: false,
        error: `Item at index ${i} quantity must be an integer between 1 and 50.`,
      };
    }
  }

  return { valid: true };
}

/**
 * Calculate order total in MYR using integer-cent arithmetic to avoid float drift.
 * @param {Array<{ price?: number, unit_price?: number, quantity: number }>} lineItems
 * @returns {number}
 */
function calculateOrderTotal(lineItems) {
  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    return 0;
  }

  let totalCents = 0;
  for (const item of lineItems) {
    const unitPrice = Number(item.unit_price ?? item.price);
    const quantity = Number(item.quantity);

    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error('Line item price must be a non-negative finite number.');
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error('Line item quantity must be a positive integer.');
    }

    totalCents += Math.round(unitPrice * 100) * quantity;
  }

  return Number((totalCents / 100).toFixed(2));
}

/**
 * Return the next allowed status in the PREPARING -> READY -> COMPLETED workflow.
 * @param {string} currentStatus
 * @returns {string | null | undefined}
 */
function getNextOrderStatus(currentStatus) {
  return STATUS_TRANSITIONS[currentStatus];
}

module.exports = {
  PICKUP_TIME_REGEX,
  STATUS_TRANSITIONS,
  validateOrderInput,
  calculateOrderTotal,
  getNextOrderStatus,
};
