import { QueryClient, QueryClientProvider, useMutation, useQuery } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InlineSkeleton } from "../components/InlineSkeleton";
import { OptimizedImage } from "../components/OptimizedImage";
import { PaginationControls } from "../components/PaginationControls";
import { useDebounce } from "../lib/useDebounce";

function DebounceHarness({ value, delayMs = 200 }: { value: string; delayMs?: number }) {
  const debounced = useDebounce(value, delayMs);
  return <span data-testid="debounced-val">{debounced}</span>;
}

describe("Frontend Performance, Media, Pagination & Skeleton UX", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces rapid search input updates via useDebounce", () => {
    const { rerender } = render(<DebounceHarness value="par" delayMs={250} />);
    expect(screen.getByTestId("debounced-val")).toHaveTextContent("par");

    rerender(<DebounceHarness value="paracetamol" delayMs={250} />);
    // Not updated immediately before delay elapses
    expect(screen.getByTestId("debounced-val")).toHaveTextContent("par");

    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.getByTestId("debounced-val")).toHaveTextContent("paracetamol");
  });

  it("renders OptimizedImage with lazy loading, explicit dimensions, and derived WebP source", () => {
    const { container } = render(
      <OptimizedImage
        src="/assets/clinic-badge.png"
        alt="Namma Arogya clinic verification seal"
        width={120}
        height={48}
      />,
    );
    const source = container.querySelector("picture source");
    const img = screen.getByRole("img", { name: /namma arogya clinic verification seal/i });
    expect(source).toHaveAttribute("type", "image/webp");
    expect(source).toHaveAttribute("srcSet", "/assets/clinic-badge.webp");
    expect(img).toHaveAttribute("loading", "lazy");
    expect(img).toHaveAttribute("decoding", "async");
    expect(img).toHaveAttribute("width", "120");
    expect(img).toHaveAttribute("height", "48");
  });

  it("renders PaginationControls with accurate range and disabled boundary controls", () => {
    const onPageChange = vi.fn();
    render(
      <PaginationControls
        page={1}
        pageSize={10}
        total={25}
        onPageChange={onPageChange}
        label="records"
      />,
    );
    expect(screen.getByText(/showing 1–10 of 25 records/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /previous/i })).toBeDisabled();

    const nextBtn = screen.getByRole("button", { name: /next/i });
    expect(nextBtn).not.toBeDisabled();
    fireEvent.click(nextBtn);
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it("renders InlineSkeleton with accessible status semantics", () => {
    render(<InlineSkeleton rows={3} label="Loading facility ledger..." />);
    const status = screen.getByRole("status", { name: /loading facility ledger/i });
    expect(status).toBeInTheDocument();
    expect(screen.getByText(/loading facility ledger/i)).toBeInTheDocument();
  });

  it("applies optimistic UI update immediately and rolls back cleanly when mutation rejects", async () => {
    vi.useRealTimers();
    let rejectCall!: (err: Error) => void;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
    });
    client.setQueryData(["demo-items"], [{ id: "1", status: "open" }]);

    function OptimisticHarness() {
      const q = useQuery({
        queryKey: ["demo-items"],
        queryFn: async () => [{ id: "1", status: "open" }],
        initialData: [{ id: "1", status: "open" }],
      });
      const mut = useMutation({
        mutationFn: () =>
          new Promise<void>((_resolve, reject) => {
            rejectCall = reject;
          }),
        onMutate: async () => {
          await client.cancelQueries({ queryKey: ["demo-items"] });
          const prev = client.getQueryData<Array<{ id: string; status: string }>>(["demo-items"]);
          client.setQueryData(["demo-items"], [{ id: "1", status: "resolved" }]);
          return { prev };
        },
        onError: (_err, _vars, ctx) => {
          if (ctx?.prev) client.setQueryData(["demo-items"], ctx.prev);
        },
      });
      return (
        <div>
          <span data-testid="opt-status">{q.data[0]?.status}</span>
          <button type="button" onClick={() => mut.mutate()}>
            Resolve
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={client}>
        <OptimisticHarness />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("opt-status")).toHaveTextContent("open");
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));

    // Immediately reflects optimistic state before Promise settles
    await vi.waitFor(() => {
      expect(screen.getByTestId("opt-status")).toHaveTextContent("resolved");
    });

    // Rejecting mutation rolls state back to 'open'
    await act(async () => {
      rejectCall(new Error("Network failure"));
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("opt-status")).toHaveTextContent("open");
    });
  });
});
