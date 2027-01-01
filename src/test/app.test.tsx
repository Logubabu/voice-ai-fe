import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "@/App";
import { decodeApiKeyDetails, VOICE_API_KEY_STORAGE } from "@/services/voiceClient";

describe("Mithra AI Voice Assistant Frontend", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("renders credential login form when no API key is in localStorage", () => {
    render(<App />);
    expect(screen.getByText("MITHRA AI")).toBeInTheDocument();
    expect(screen.getByLabelText(/Email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Password/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Sign In/i })).toBeInTheDocument();
  });

  it("decodes structured API key claims and renders identity from localStorage", () => {
    const claims = {
      user_id: "u-1",
      email: "admin@uniqmindtech.com",
      full_name: "Super Admin",
      role: "super_admin",
      organization_id: "org-1",
      organization_name: "UNIQ MIND TECH",
      plan_code: "free",
      scopes: ["telecalling", "voice_bridge"],
    };
    const encoded = btoa(JSON.stringify(claims))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const key = `mth_testsecret.${encoded}`;

    const decoded = decodeApiKeyDetails(key);
    expect(decoded?.email).toBe("admin@uniqmindtech.com");
    expect(decoded?.organization_name).toBe("UNIQ MIND TECH");

    localStorage.setItem(VOICE_API_KEY_STORAGE, key);
    render(<App />);
    expect(screen.getByText(/Decoded API Key Identity/i)).toBeInTheDocument();
    expect(screen.getByText(/Super Admin \(admin@uniqmindtech\.com\)/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start Voice Session/i })).toBeInTheDocument();
  });
});
