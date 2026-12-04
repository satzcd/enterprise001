<?php

namespace App\Http\Controllers;

use App\Exceptions\ProductNotFoundException;
use App\Exceptions\CartItemNotFoundException;
use App\Exceptions\CartItemForbiddenException;
use App\Http\Requests\AddCartItemRequest;
use App\Http\Requests\UpdateCartItemRequest;
use App\Services\CartService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class CartController extends Controller
{
    public function __construct(
        private CartService $cartService
    ) {
    }

    public function index($userId): JsonResponse
    {
        $items = $this->cartService->getCart($userId);

        return response()->json(
            [
                'message' => 'Berhasil mengambil keranjang',
                'data' => [
                    'user_id' => (int) $userId,
                    'items' => $items,
                    'total_quantity' => $items->sum('quantity'),
                ],
            ]
        );
    }

    public function store(AddCartItemRequest $request): JsonResponse
    {
        try {
            $item = $this->cartService->addItem(
                $request->user_id,
                $request->product_id,
                $request->quantity
            );

            return response()->json($item, 201);
        } catch (ProductNotFoundException $e) {
            return response()->json([
                'message' => $e->getMessage(),
            ], 404);
        }catch (throwable $e) {
            return $this->errorResponse($e->getMessage(), 500);
        }
    }


    public function update(
        UpdateCartItemRequest $request,
        $id
    ): JsonResponse {
        try {
            $item = $this->cartService->updateQuantity(
                $id,
                $request->quantity,
                $request->header('X-User-Id'),
                $request->header('X-User-Role')
            );

            return response()->json($item);
        } catch (CartItemNotFoundException $e) {
            return response()->json([
                'message' => $e->getMessage(),
            ], 404);
        } catch (CartItemForbiddenException $e) {
            return response()->json([
                'message' => $e->getMessage(),
            ], 403);
        }
    }

    public function destroy(Request $request, $id): JsonResponse
    {
        try {
            $this->cartService->removeItem(
                $id,
                $request->header('X-User-Id'),
                $request->header('X-User-Role')
            );

            return response()->json([
                'message' => 'Cart item removed',
            ]);
        } catch (CartItemNotFoundException $e) {
            return response()->json([
                'message' => $e->getMessage(),
            ], 404);
        } catch (CartItemForbiddenException $e) {
            return response()->json([
                'message' => $e->getMessage(),
            ], 403);
        }
    }

    public function clear($userId): JsonResponse
    {
        $this->cartService->clearCart($userId);

        return response()->json([
            'message' => 'Cart cleared',
        ]);
    }


}
