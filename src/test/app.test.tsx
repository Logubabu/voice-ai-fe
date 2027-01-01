import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "@/App";

describe("Mithra AI Voice Assistant Frontend", () => {
  it("renders Mithra AI branding and API key input", () => {
    render(<App />);
    expect(screen.getByText("MITHRA AI")).toBeInTheDocument();
    expect(screen.getByLabelText(/Mithra API Key/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start Voice Session/i })).toBeInTheDocument();
  });

  it("shows validation error when starting session without an API key", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /Start Voice Session/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/API key is required/i);
  });
});
