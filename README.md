<div align="center">

<br />

# 🔐 DVX-CLM
### **DevOpsVaultX Central License Manager (`DVX-ONE-CODE`)**

*Zero-cost, edge-native, hardware-bound software licensing & live installation management platform.*

<br />

[![Edge Runtime](https://img.shields.io/badge/Edge%20API-Cloudflare%20Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Database](https://img.shields.io/badge/Storage-Cloudflare%20D1-F38020?style=for-the-badge&logo=sqlite&logoColor=white)](https://developers.cloudflare.com/d1/)
[![Frontend](https://img.shields.io/badge/Admin%20Portal-React%20%2B%20TypeScript-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![Activation](https://img.shields.io/badge/Activation-DVX--ONE--CODE-10B981?style=for-the-badge)](#-key-capabilities)
[![License](https://img.shields.io/badge/License-Proprietary-EF4444?style=for-the-badge)](#-license--ownership)

</div>

---

## ✨ Overview

**DVX-CLM** is a lightweight, self-hosted licensing authority built for desktop, POS, CLI, and on-premise applications. It issues hardware-bound **`DVX-ONE-CODE`** activation keys paired with an Obsidian-Glass Admin Portal for full license lifecycle management, dynamic plans & offers, and live client installation tracking.

---

## 🚀 Key Capabilities

| Capability | Description |
| :--- | :--- |
| **`DVX-ONE-CODE` Activation** | Simple 1-code activation keys (`DVX-ONE-CODE-LIC-...`) with automatic hardware binding and offline grace support. |
| **Hardware Binding** | Binds each activation code strictly to a client's unique Device ID fingerprint. |
| **Full Lifecycle Control** | Issue, renew, revoke, reactivate, delete, and audit licenses from a zero-scroll Obsidian-Glass Admin Portal. |
| **Dynamic Plans & Offers** | Create and customize subscription tiers, launch specials, discounts, and festival offers with gradient cards. |
| **Live Client Telemetry** | Monitor connected desktop installations, active versions, and enforce license revocation in real time. |
| **Immutable Audit Trail** | Tracks every issuance, activation, renewal, revocation, and reactivation event with UTC timestamps. |
| **Zero Runtime Dependencies** | Edge backend built on pure TypeScript and Cloudflare Workers + D1 for minimal latency. |

---

## 🏗 High-Level Architecture

```mermaid
flowchart LR
    Admin["Admin Portal\n(React + Vite)"] -->|HTTPS + Bearer Auth| Edge["Edge Licensing API\n(Cloudflare Workers)"]
    Edge -->|Prepared Queries| DB[("Edge SQLite\n(Cloudflare D1)")]
    Client["Client Application"] -->|DVX-ONE-CODE Activation\n& Periodic Heartbeat| Edge
```

---

## 📦 License Tiers

Built-in default tiers (with full support for custom durations, launch plans, and promotional offers):

| Tier | Duration | Typical Use Case |
| :--- | :---: | :--- |
| `TRIAL_14D` | 14 Days | Product evaluation & onboarding |
| `SHORT_30D` | 30 Days | Short-term / monthly access |
| `ANNUAL_1Y` | 1 Year | Standard annual subscription |
| `BIENNIAL_2Y` | 2 Years | Multi-year deployment |
| `LONG_3Y` | 3 Years | Long-term enterprise agreement |

---

## 🔒 Security Architecture

- **Constant-Time Authentication**: Admin bearer tokens are validated using constant-time byte comparison to mitigate timing side-channels.
- **Strict Origin Isolation**: Configurable CORS allowlist restricts browser access to authorized portal origins only.
- **Hardware-Bound Activation**: Activation keys are bound to a single Device ID and enforce revocation & expiry in real time.
- **Ephemeral Client Sessions**: Admin credentials default to `sessionStorage` and are cleared automatically when the browser tab closes.

---

## 🛠 Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend (`backend/`)** | Cloudflare Workers, TypeScript |
| **Database** | Cloudflare D1 (Distributed Edge SQLite) |
| **Frontend (`frontend/`)** | React 19, TypeScript, Vite |
| **Automation** | GitHub Actions CI/CD |

---

## ©️ License & Ownership

**Copyright © 2026 DevOpsVaultX (Sachin Thokal). All Rights Reserved.**

This repository and all source code, designs, and documentation contained herein are **Proprietary and Confidential** — see [LICENSE](LICENSE).  
No permission is granted to copy, modify, fork, redistribute, sublicense, or use this software for any personal or commercial purpose without explicit written authorization from the copyright holder.
