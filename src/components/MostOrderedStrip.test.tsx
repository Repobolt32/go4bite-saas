import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import MostOrderedStrip from "@/components/MostOrderedStrip";
import { MenuItem } from "@/types/menu";

const baseItem: MenuItem = {
  id: "1",
  name: "Butter Chicken",
  price: 350,
  category: "Main Course",
  image_url: "https://images.unsplash.com/photo-1234567890",
  tags: [],
  is_available: true,
};

const stub = {
  getQuantity: () => 0,
  onAdd: () => {},
  onRemove: () => {},
};

describe("MostOrderedStrip", () => {
  it("renders nothing when items is []", () => {
    const { container } = render(<MostOrderedStrip items={[]} {...stub} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/most ordered/i)).not.toBeInTheDocument();
  });

  it("renders nothing when no item carries a matching tag", () => {
    const items: MenuItem[] = [
      { ...baseItem, id: "1", tags: [] },
      { ...baseItem, id: "2", name: "Jeera Rice", tags: ["Spicy"] },
    ];
    const { container } = render(<MostOrderedStrip items={items} {...stub} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/most ordered/i)).not.toBeInTheDocument();
  });

  it("renders a heading and the matching cards when at least one item has Most Ordered", () => {
    const items: MenuItem[] = [
      { ...baseItem, id: "1", name: "Butter Chicken", tags: ["Most Ordered"] },
      { ...baseItem, id: "2", name: "Jeera Rice", tags: [] },
    ];
    const { container } = render(<MostOrderedStrip items={items} {...stub} />);

    expect(screen.getByText(/most ordered/i)).toBeInTheDocument();
    // matching card is rendered (preserve MenuItemCard aria-label)
    expect(screen.getByLabelText("Add Butter Chicken to cart")).toBeInTheDocument();
    // non-matching card is not rendered in strip
    expect(screen.queryByLabelText("Add Jeera Rice to cart")).not.toBeInTheDocument();
    // heading has store styling
    const heading = screen.getByText(/most ordered/i);
    expect(heading.className).toMatch(/font-display/);
    expect(heading.className).toMatch(/text-store-ink/);
    // container uses hide-scrollbar and flex gap
    const scrollContainer = container.querySelector(".overflow-x-auto.hide-scrollbar");
    expect(scrollContainer).toBeInTheDocument();
    const flexRow = container.querySelector(".flex.gap-4");
    expect(flexRow).toBeInTheDocument();
    // wrapper is fixed width non-shrinking
    const wrapper = container.querySelector(".w-72.shrink-0");
    expect(wrapper).toBeInTheDocument();
  });

  it('an item tagged ["Recommended"] is included', () => {
    const items: MenuItem[] = [
      { ...baseItem, id: "1", name: "Paneer Tikka", tags: ["Recommended"] },
    ];
    render(<MostOrderedStrip items={items} {...stub} />);
    expect(screen.getByText(/most ordered/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Add Paneer Tikka to cart")).toBeInTheDocument();
  });

  it("an item with no matching tag is excluded", () => {
    const items: MenuItem[] = [
      { ...baseItem, id: "1", name: "Butter Chicken", tags: ["Most Ordered"] },
      { ...baseItem, id: "2", name: "Plain Naan", tags: [] },
      { ...baseItem, id: "3", name: "Cold Drink", tags: ["Popular"] },
    ];
    render(<MostOrderedStrip items={items} {...stub} />);
    expect(screen.getByLabelText("Add Butter Chicken to cart")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add Plain Naan to cart")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Add Cold Drink to cart")).not.toBeInTheDocument();
  });
});
