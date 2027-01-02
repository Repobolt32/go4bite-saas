import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import CancelledOrdersSection from '@/components/owner/CancelledOrdersSection';
import type { CancelledOrdersPage } from '@/lib/cancelledOrdersRead';
import { makeCancelledOrder, makeCancelledReturn } from '../../helpers/ownerOrderFixtures';

vi.mock('@/components/owner/ReturnControl', () => ({
  default: () => <div data-testid="mock-return-control" />,
}));
vi.mock('@/components/owner/ReturnOtpPanel', () => ({
  default: () => <div data-testid="mock-otp-panel" />,
}));

function page(overrides: Partial<CancelledOrdersPage> = {}): CancelledOrdersPage {
  return {
    orders: [],
    linkedOrder: null,
    highlightedId: null,
    returns: {},
    query: '',
    page: 1,
    nextPage: null,
    ...overrides,
  };
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  cleanup();
});

describe('CancelledOrdersSection', () => {
  it('renders the empty default and searching states', () => {
    const onSearch = vi.fn();
    const { rerender } = render(
      <CancelledOrdersSection data={page()} searchValue="" onSearchValueChange={onSearch} />,
    );
    expect(screen.getByText('No cancelled orders')).toBeTruthy();
    expect(screen.getByText('Cancelled (0)')).toBeTruthy();
    expect(screen.queryByTestId('cancelled-search-clear')).toBeNull();

    rerender(
      <CancelledOrdersSection
        data={page({ query: 'Riya' })}
        searchValue="Riya"
        onSearchValueChange={onSearch}
        searching
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('Searching cancelled orders');

    rerender(
      <CancelledOrdersSection
        data={page({ query: 'Riya' })}
        searchValue="Riya"
        onSearchValueChange={onSearch}
      />,
    );
    expect(screen.getByText('No cancelled orders match your search')).toBeTruthy();
    expect(screen.getByText(/No matches for/)).toBeTruthy();
    expect(screen.getByText(/Riya/)).toBeTruthy();
  });

  it('wires search input changes and clear button', () => {
    const onSearch = vi.fn();
    render(
      <CancelledOrdersSection data={page()} searchValue="abc" onSearchValueChange={onSearch} />,
    );
    fireEvent.change(screen.getByTestId('cancelled-search-input'), {
      target: { value: 'Riya' },
    });
    expect(onSearch).toHaveBeenCalledWith('Riya');
    fireEvent.click(screen.getByTestId('cancelled-search-clear'));
    expect(onSearch).toHaveBeenLastCalledWith('');
  });

  it('prepends a linked order not already in the page and maps returns by order id', () => {
    const linked = makeCancelledOrder({ id: 'linked', friendly_id: 'L-1' });
    const normal = makeCancelledOrder({ id: 'normal', friendly_id: 'N-1', payment_method: 'cod', payment_status: 'pending', refund_status: null });
    const ret = makeCancelledReturn({ order_id: 'normal' });
    render(
      <CancelledOrdersSection
        data={page({
          orders: [normal],
          linkedOrder: linked,
          returns: { normal: ret },
        })}
        searchValue=""
        onSearchValueChange={() => {}}
      />,
    );
    expect(screen.getByText('Cancelled (2)')).toBeTruthy();
    const cards = screen.getAllByTestId('cancelled-order-card');
    expect(cards.map((c) => c.getAttribute('data-order-id'))).toEqual(['linked', 'normal']);
    expect(cards[1].getAttribute('data-case')).toBe('1');
    expect(cards[0].getAttribute('data-case')).toBe('2');
  });

  it('does not duplicate a linked order that is already in the page', () => {
    const normal = makeCancelledOrder({ id: 'normal' });
    render(
      <CancelledOrdersSection
        data={page({ orders: [normal], linkedOrder: normal })}
        searchValue=""
        onSearchValueChange={() => {}}
      />,
    );
    expect(screen.getAllByTestId('cancelled-order-card')).toHaveLength(1);
  });

  it('highlights and scrolls the target card into view', () => {
    const a = makeCancelledOrder({ id: 'a' });
    const b = makeCancelledOrder({ id: 'b' });
    render(
      <CancelledOrdersSection
        data={page({ orders: [a, b], highlightedId: 'b' })}
        searchValue=""
        onSearchValueChange={() => {}}
      />,
    );
    const cards = screen.getAllByTestId('cancelled-order-card');
    expect(cards[0].getAttribute('data-highlighted')).toBe('false');
    expect(cards[1].getAttribute('data-highlighted')).toBe('true');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
  });

  it('shows load more only when there is a next page and wires loading/error states', () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(
      <CancelledOrdersSection
        data={page({ orders: [makeCancelledOrder()], nextPage: 2 })}
        searchValue=""
        onSearchValueChange={() => {}}
        onLoadMore={onLoadMore}
      />,
    );
    fireEvent.click(screen.getByText('Load more'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    rerender(
      <CancelledOrdersSection
        data={page({ orders: [makeCancelledOrder()], nextPage: 2 })}
        searchValue=""
        onSearchValueChange={() => {}}
        onLoadMore={onLoadMore}
        loadingMore
        loadMoreError="Could not load more"
      />,
    );
    const loadingButton = screen.getByText('Loading...') as HTMLButtonElement;
    expect(loadingButton.disabled).toBe(true);
    expect(screen.getByText('Could not load more')).toBeTruthy();

    rerender(
      <CancelledOrdersSection
        data={page({ orders: [makeCancelledOrder()], nextPage: null })}
        searchValue=""
        onSearchValueChange={() => {}}
        onLoadMore={onLoadMore}
      />,
    );
    expect(screen.queryByText('Load more')).toBeNull();
  });
});
