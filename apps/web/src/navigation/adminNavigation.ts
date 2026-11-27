import {
  BarChart3,
  Boxes,
  ClipboardList,
  Clock,
  Layers,
  ListFilter,
  Package,
  PackageCheck,
  Truck,
  Users,
  Warehouse,
  type LucideIcon,
} from "lucide-react";

export type AdminNavigationItem = {
  label: string;
  to: string;
  icon: LucideIcon;
  matches: (pathname: string) => boolean;
};

export type AdminNavigationSection = {
  label: string;
  items: AdminNavigationItem[];
};

export const adminNavigation: AdminNavigationSection[] = [
  {
    label: "Operación",
    items: [
      {
        label: "Pedidos activos",
        to: "/orders",
        icon: ClipboardList,
        matches: (pathname) => pathname === "/orders",
      },
      {
        label: "Pedidos entregados",
        to: "/admin/pedidos-entregados",
        icon: PackageCheck,
        matches: (pathname) => pathname === "/admin/pedidos-entregados",
      },
      {
        label: "Pedidos expirados",
        to: "/expirados",
        icon: Clock,
        matches: (pathname) => pathname === "/expirados",
      },
      {
        label: "Recolecciones",
        to: "/recolecciones",
        icon: Truck,
        matches: (pathname) => pathname === "/recolecciones",
      },
    ],
  },
  {
    label: "Administración",
    items: [
      {
        label: "Productos",
        to: "/admin/pricing",
        icon: Package,
        matches: (pathname) => pathname === "/admin/pricing"
          || pathname.startsWith("/admin/products/")
          || pathname === "/admin/production-capacity",
      },
      {
        label: "Inventario de productos",
        to: "/admin/inventory",
        icon: Warehouse,
        matches: (pathname) => pathname === "/admin/inventory",
      },
      {
        label: "Suministros",
        to: "/admin/supplies-inventory",
        icon: Boxes,
        matches: (pathname) => pathname === "/admin/supplies-inventory",
      },
      {
        label: "Grupos de precios",
        to: "/admin/pricing-groups",
        icon: Layers,
        matches: (pathname) => pathname === "/admin/pricing-groups",
      },
      {
        label: "Personal",
        to: "/admin/branches",
        icon: Users,
        matches: (pathname) => pathname === "/admin/branches",
      },
    ],
  },
  {
    label: "Reportes",
    items: [
      {
        label: "Dashboard",
        to: "/admin/dashboard",
        icon: BarChart3,
        matches: (pathname) => pathname === "/admin/dashboard",
      },
      {
        label: "Producto y parámetro",
        to: "/admin/reports/product-params",
        icon: ListFilter,
        matches: (pathname) => pathname === "/admin/reports/product-params",
      },
    ],
  },
];

export function adminNavigationForRole(role: string | undefined) {
  return role === "ADMIN" ? adminNavigation : [];
}

export function isAdminNavigationItemActive(item: AdminNavigationItem, pathname: string) {
  return item.matches(pathname);
}
