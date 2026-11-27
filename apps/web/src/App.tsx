import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Login from "./pages/Login";
import Products from "./pages/Products";
import AdminPricing from "./pages/AdminPricing";
import RegisterCustomer from "./pages/RegisterCustomer";
import NewOrder from "./pages/NewOrder";
import ActiveOrders from "./pages/ActiveOrders";
import AdminProductEdit from "./pages/AdminProductEdit";
import DashboardPage from "./pages/DashboardPage";
import AdminProductParamReport from "./pages/AdminProductParamReport";
import AdminProductNew from "./pages/AdminProductNew";
import AdminBranches from "./pages/AdminBranches";
import ProductionCapacityBoard from "./pages/ProductionCapacityBoard";
import "./index.css";
import { SocketProvider } from "./contexts/SocketContext";
import { ErrorBoundary } from "./ErrorBoundary";
import { ProtectedRoute, ProtectedAdminRoute } from "./auth/ProtectedRoutes";
import { useAuth } from "./auth/useAuth";
import { AuthProvider } from "./auth/AuthContext";
import React from "react";
import DeliveredOrdersPage from "./pages/DeliveredOrdersPage";
import ExpiredOrdersPage from "./pages/ExpiredOrdersPage";
import AdminPricingGroups from "./pages/AdminPricingGroups";
import AdminLayout from "./layouts/AdminLayout";
import AdminInventory from "./pages/AdminInventory";
import AdminSuppliesInventory from "./pages/AdminSuppliesInventory";
import TrackOrderPage from "./pages/TrackOrderPage";
import PickupRequests from "./pages/PickupRequests";

function HomeRedirect() {
  const { user, loading } = useAuth();
  if (loading) return <div style={{ padding: 20 }}>Cargando...</div>;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={user.role === "ADMIN" ? "/admin/pricing" : "/orders"} replace />;
}

function InternalAppRoutes() {
  return (
    <SocketProvider>
      <Routes>
        <Route path="/login" element={<Login />} />

        <Route element={<ProtectedRoute />}>
          <Route path="/register" element={<RegisterCustomer />} />
          <Route path="/orders/new" element={<NewOrder />} />
          <Route path="/orders" element={<ActiveOrders />} />
          <Route path="/products" element={<Products />} />
          <Route path="/recolecciones" element={<PickupRequests />} />
          <Route path="/expirados" element={<ExpiredOrdersPage />} />
        </Route>

        <Route element={<ProtectedAdminRoute />}>
          <Route element={<AdminLayout />}>
            <Route path="/admin/products/new" element={<AdminProductNew />} />
            <Route path="/admin/products/:id" element={<AdminProductEdit />} />
            <Route path="/admin/pricing" element={<AdminPricing />} />
            <Route path="/admin/inventory" element={<AdminInventory />} />
            <Route path="/admin/supplies-inventory" element={<AdminSuppliesInventory />} />
            <Route path="/admin/pricing-groups" element={<AdminPricingGroups />} />
            <Route path="/admin/production-capacity" element={<ProductionCapacityBoard />} />
            <Route path="/admin/branches" element={<AdminBranches />} />
            <Route path="/admin/dashboard" element={<DashboardPage />} />
            <Route path="/admin/reports/product-params" element={<AdminProductParamReport />} />
            <Route path="/admin/pedidos-entregados" element={<DeliveredOrdersPage />} />
          </Route>
        </Route>

        <Route path="*" element={<HomeRedirect />} />
      </Routes>
    </SocketProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
        <ErrorBoundary>
          <BrowserRouter>
            <Routes>
              <Route path="/track/:token" element={<TrackOrderPage />} />
              <Route path="*" element={<InternalAppRoutes />} />
            </Routes>
          </BrowserRouter>
      </ErrorBoundary>
    </AuthProvider>
  );
}
