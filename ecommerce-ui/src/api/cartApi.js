import { ApiError, request } from "./http";

const BASE_URL = import.meta.env.VITE_GATEWAY_URL || import.meta.env.VITE_CART_URL || "http://localhost:8080";

export async function getCart(userId) {
  const response = await request(BASE_URL, `/carts/${userId}`);
  const items = Array.isArray(response) ? response : response?.data?.items;

  if (!Array.isArray(items)) {
    throw new ApiError("Format respons keranjang tidak valid", { status: 502 });
  }

  return items;
}

export const addToCart = (userId, productId, quantity) =>
  request(BASE_URL, "/carts", {
    method: "POST",
    body: { user_id: userId, product_id: productId, quantity },
  });

export const updateCartItem = (itemId, quantity) =>
  request(BASE_URL, `/carts/items/${itemId}`, {
    method: "PUT",
    body: { quantity },
  });

export const removeCartItem = (itemId) =>
  request(BASE_URL, `/carts/items/${itemId}`, { method: "DELETE" });

export const clearCart = (userId) =>
  request(BASE_URL, `/carts/${userId}`, { method: "DELETE" });
