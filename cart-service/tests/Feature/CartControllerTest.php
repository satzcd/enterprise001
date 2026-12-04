<?php

namespace Tests\Feature;

use App\Exceptions\CartItemForbiddenException;
use App\Services\CartService;
use Mockery;
use Tests\TestCase;

class CartControllerTest extends TestCase
{
    public function test_empty_cart_returns_the_expected_response_envelope(): void
    {
        $cartService = Mockery::mock(CartService::class);
        $cartService->shouldReceive('getCart')->once()->with('1')->andReturn(collect());
        $this->app->instance(CartService::class, $cartService);

        $this->getJson('/carts/1')
            ->assertOk()
            ->assertExactJson([
                'message' => 'Berhasil mengambil keranjang',
                'data' => [
                    'user_id' => 1,
                    'items' => [],
                    'total_quantity' => 0,
                ],
            ]);
    }

    public function test_cart_total_quantity_is_the_sum_of_item_quantities(): void
    {
        $cartService = Mockery::mock(CartService::class);
        $cartService->shouldReceive('getCart')->once()->with('1')->andReturn(collect([
            ['id' => 1, 'user_id' => 1, 'product_id' => 10, 'quantity' => 2],
            ['id' => 2, 'user_id' => 1, 'product_id' => 11, 'quantity' => 3],
        ]));
        $this->app->instance(CartService::class, $cartService);

        $this->getJson('/carts/1')
            ->assertOk()
            ->assertJsonPath('data.total_quantity', 5);
    }

    public function test_item_mutations_forward_gateway_identity_and_reject_non_owners(): void
    {
        $cartService = Mockery::mock(CartService::class);
        $cartService
            ->shouldReceive('updateQuantity')
            ->once()
            ->with('7', 3, '2', 'customer')
            ->andThrow(new CartItemForbiddenException('Item ini bukan milikmu'));
        $cartService
            ->shouldReceive('removeItem')
            ->once()
            ->with('7', '2', 'customer')
            ->andThrow(new CartItemForbiddenException('Item ini bukan milikmu'));
        $this->app->instance(CartService::class, $cartService);
        $headers = ['X-User-Id' => '2', 'X-User-Role' => 'customer'];

        $this->putJson('/carts/items/7', ['quantity' => 3], $headers)
            ->assertForbidden()
            ->assertExactJson(['message' => 'Item ini bukan milikmu']);

        $this->deleteJson('/carts/items/7', [], $headers)
            ->assertForbidden()
            ->assertExactJson(['message' => 'Item ini bukan milikmu']);
    }
}
