<?php

namespace App\Services;

use App\Exceptions\ProductNotFoundException;
use App\Exceptions\CartItemNotFoundException;
use App\Exceptions\CartItemForbiddenException;
use App\Models\CartItem;

class CartService
{
    public function __construct(private ProductService $productService)
    {
    }

    public function getCart($userId)
    {
        return CartItem::forUser($userId)
            ->orderBy('id')
            ->get();
    }

    public function addItem($userId, $productId, $quantity)
    {
        $product = $this->productService->getProduct((int) $productId);

        if ($product === null) {
            throw new ProductNotFoundException((int) $productId);
        }

        $item = CartItem::firstOrNew([
            'user_id' => $userId,
            'product_id' => $productId,
        ]);

        $item->quantity = ($item->exists ? $item->quantity : 0) + $quantity;
        $item->save();

        return $item;
    }

    public function updateQuantity($id, $quantity, ?string $userId, ?string $userRole)
    {
        $item = CartItem::find($id);

        if (!$item) {
            throw new CartItemNotFoundException('Cart item not found');
        }

        $this->ensureCanManageItem($item, $userId, $userRole);

        $item->quantity = $quantity;
        $item->save();

        return $item;
    }

    public function removeItem($id, ?string $userId, ?string $userRole)
    {
        $item = CartItem::find($id);

        if (!$item) {
            throw new CartItemNotFoundException('Cart item not found');
        }

        $this->ensureCanManageItem($item, $userId, $userRole);

        $item->delete();
    }

    public function clearCart($userId)
    {
        CartItem::forUser($userId)->delete();
    }

    private function ensureCanManageItem(
        CartItem $item,
        ?string $userId,
        ?string $userRole
    ): void {
        if ($userRole === 'admin') {
            return;
        }

        if (
            $userId === null ||
            !ctype_digit($userId) ||
            (int) $item->user_id !== (int) $userId
        ) {
            throw new CartItemForbiddenException('Item ini bukan milikmu');
        }
    }
}