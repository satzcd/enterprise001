import { request } from "./http";
import { getCart } from "./cartApi";
import { getProduct } from "./productApi";
import { getProductReviews } from "./reviewApi";

const PRODUCT_URL = import.meta.env.VITE_GATEWAY_URL || import.meta.env.VITE_PRODUCT_URL || "http://localhost:8080";

// Daftar produk beserta ringkasan rating.
// Penggabungannya dikerjakan gateway lewat /catalog, jadi browser cukup 1 panggilan.
// meta.stale: daftar produk berasal dari cadangan. meta.degraded: service yang sedang bermasalah.
export async function getProductsWithRating() {
  const { data, meta } = await request(PRODUCT_URL, "/catalog");
  return { products: data, meta };
}

// Detail produk beserta ulasannya.
export async function getProductDetail(productId) {
  const [productResult, reviewResult] = await Promise.allSettled([
    getProduct(productId),
    getProductReviews(productId),
  ]);

  if (productResult.status === "rejected") {
    throw productResult.reason;
  }

  return {
    product: productResult.value,
    reviews: reviewResult.status === "fulfilled" ? reviewResult.value : null,
  };
}

// Detail keranjang beserta informasi produk.
export async function getCartDetail(userId) {
  const cartItems = await getCart(userId);

  const items = await Promise.all(
    cartItems.map(async (item) => {
      try {
        const product = await getProduct(item.product_id);

        return {
          ...item,
          product,
        };
      } catch {
        return {
          ...item,
          product: null,
        };
      }
    }),
  );

  const totalPrice = items.reduce(
    (sum, item) =>
      sum + (item.product ? Number(item.product.price) * item.quantity : 0),
    0,
  );

  return {
    items,
    totalPrice,
  };
}
