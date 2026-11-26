import type { Request, Response } from "express";
import { prisma } from "../lib/prisma";
import {
  ShippingAddressError,
  validateBranchShippingOriginInput,
} from "../services/shipping-address.service";

function parseId(value: unknown): number | null {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

// GET /admin/branches/:branchId/shipping-origin
export async function getBranchShippingOrigin(req: Request, res: Response) {
  try {
    const branchId = parseId(req.params.branchId);
    if (!branchId) {
      return res.status(400).json({ error: "ID de sucursal inválido" });
    }

    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true },
    });
    if (!branch) {
      return res.status(404).json({ error: "Sucursal no encontrada" });
    }

    const shippingOrigin = await prisma.branchShippingOrigin.findUnique({
      where: { branchId },
    });

    res.json({ shippingOrigin });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al obtener el origen de envío de la sucursal" });
  }
}

// PUT /admin/branches/:branchId/shipping-origin
export async function upsertBranchShippingOrigin(req: Request, res: Response) {
  try {
    const branchId = parseId(req.params.branchId);
    if (!branchId) {
      return res.status(400).json({ error: "ID de sucursal inválido" });
    }

    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true },
    });
    if (!branch) {
      return res.status(404).json({ error: "Sucursal no encontrada" });
    }

    let data;
    try {
      data = validateBranchShippingOriginInput(req.body);
    } catch (validationError) {
      if (validationError instanceof ShippingAddressError) {
        return res.status(validationError.status).json({ error: validationError.message });
      }
      throw validationError;
    }

    const shippingOrigin = await prisma.branchShippingOrigin.upsert({
      where: { branchId },
      create: { branchId, ...data },
      update: { ...data },
    });

    res.json({ shippingOrigin });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Error al guardar el origen de envío de la sucursal" });
  }
}
