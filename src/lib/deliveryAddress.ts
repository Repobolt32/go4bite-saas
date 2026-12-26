export const DELIVERY_ADDRESS_MIN_LENGTH = 5;
export const DELIVERY_ADDRESS_MAX_LENGTH = 500;
export const DELIVERY_ADDRESS_ERROR =
  `Please enter your complete delivery address (${DELIVERY_ADDRESS_MIN_LENGTH}–${DELIVERY_ADDRESS_MAX_LENGTH} characters).`;

export function isValidDeliveryAddress(address: unknown): address is string {
  if (typeof address !== 'string') return false;
  const length = address.trim().length;
  return length >= DELIVERY_ADDRESS_MIN_LENGTH && length <= DELIVERY_ADDRESS_MAX_LENGTH;
}
