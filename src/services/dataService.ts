import fs from "fs";
import path from "path";
import {
  IAdmin,
  ICategory,
  IBrand,
  IProduct,
  ISupplier,
  IPurchase,
  ISale,
  ISaleItem,
  ICustomer,
  ICustomerLedgerEntry,
  IPayment,
  IInventoryMovement,
  IExpense,
  ICustomFieldDefinition,
  IProductPost,
  IShopSettings,
  IAuditLog,
  IFinancialSummary,
} from "@/types";
import { hashPassword } from "@/lib/auth";
import { connectDB } from "@/lib/db";
import {
  Brand,
  Category,
  Customer,
  CustomerLedgerEntry,
  Payment,
  Product,
  Sale,
  ShopSettings,
  Supplier,
} from "@/models";
import { preciseAdd, preciseSubtract, preciseMultiply } from "@/lib/currency";
import { generateInvoiceNumber } from "@/lib/utils";

// Local persistent JSON database path
const DATA_DIR = path.join(process.cwd(), "data");
const DB_FILE = path.join(DATA_DIR, "dilshad_store.json");
const DATABASE_WRITES_LOCKED = true;
const DATABASE_WRITE_LOCK_MESSAGE =
  "Your database free trial is complete. Adding new data is temporarily unavailable. Please try again later.";

function assertDatabaseWritesAllowed() {
  if (DATABASE_WRITES_LOCKED) {
    throw new Error(DATABASE_WRITE_LOCK_MESSAGE);
  }
}

interface DatabaseSchema {
  admins: IAdmin[];
  categories: ICategory[];
  brands: IBrand[];
  products: IProduct[];
  suppliers: ISupplier[];
  purchases: IPurchase[];
  sales: ISale[];
  customers: ICustomer[];
  ledgerEntries: ICustomerLedgerEntry[];
  payments: IPayment[];
  inventoryMovements: IInventoryMovement[];
  expenses: IExpense[];
  customFields: ICustomFieldDefinition[];
  productPosts: IProductPost[];
  settings: IShopSettings;
  auditLogs: IAuditLog[];
}

// In-Memory cache of DB schema
let dbCache: DatabaseSchema | null = null;

// Ensure storage file and directory exist
function ensureDB(): DatabaseSchema {
  if (dbCache) return dbCache;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  if (fs.existsSync(DB_FILE)) {
    try {
      const raw = fs.readFileSync(DB_FILE, "utf-8");
      dbCache = JSON.parse(raw);
      return dbCache!;
    } catch (e) {
      console.error("Error reading database file, recreating...", e);
    }
  }

  // Initial fresh database structure
  const initialData: DatabaseSchema = {
    admins: [],
    categories: [],
    brands: [],
    products: [],
    suppliers: [],
    purchases: [],
    sales: [],
    customers: [],
    ledgerEntries: [],
    payments: [],
    inventoryMovements: [],
    expenses: [],
    customFields: [],
    productPosts: [],
    settings: {
      shopName: "",
      shopLogo: "",
      theme: "sky",
      address: "Shop # 12, Basement, Mobile City Plaza, Saddar, Karachi",
      timeZone: "Asia/Karachi",
      phone: "+92 300 2345678",
      email: "dilshad@gmail.com",
      currencySymbol: "Rs.",
      defaultLowStockAlert: 5,
      invoicePrefix: "INV",
      invoiceFooterNotes: "Mobile parts checked before sale. No warranty on flex cables without tester seal.",
      termsAndConditions: "1. Return or exchange within 3 days with original seal.\n2. Burnt or physically broken parts carry no warranty.",
      allowNegativeStock: false,
      defaultPaymentMethod: "Cash",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    auditLogs: [],
  };

  fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2), "utf-8");
  dbCache = initialData;
  return dbCache;
}

// Persist cache to disk
function saveDB() {
  if (!dbCache) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DB_FILE, JSON.stringify(dbCache, null, 2), "utf-8");
  } catch (error) {
    console.error("Failed to save database file:", error);
  }
}

// Generate simple string ID
function generateId(): string {
  return "id_" + Date.now().toString(36) + "_" + Math.random().toString(36).substring(2, 7);
}

type MongoProductRecord = Omit<IProduct, "_id" | "createdAt" | "updatedAt"> & {
  productId?: string;
  _id?: { toString(): string };
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

type MongoCategoryRecord = Omit<ICategory, "_id" | "createdAt"> & {
  categoryId?: string;
  _id?: { toString(): string };
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

type MongoBrandRecord = Omit<IBrand, "_id" | "createdAt"> & {
  brandId?: string;
  _id?: { toString(): string };
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

function mongoProductToRecord(product: MongoProductRecord): IProduct {
  const { _id, productId, createdAt, updatedAt, ...fields } = product;
  return {
    ...fields,
    _id: productId || String(_id),
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : new Date().toISOString(),
  };
}

function mongoCategoryToRecord(category: MongoCategoryRecord): ICategory {
  const { _id, categoryId, createdAt, ...fields } = category;
  return {
    ...fields,
    _id: categoryId || String(_id),
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
  };
}

function mongoBrandToRecord(brand: MongoBrandRecord): IBrand {
  const { _id, brandId, createdAt, ...fields } = brand;
  return {
    ...fields,
    _id: brandId || String(_id),
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
  };
}

async function syncMongoCatalogToLocal() {
  const db = ensureDB();
  for (const product of db.products) {
    if (!db.categories.some((category) => category.name.toLowerCase() === product.category.toLowerCase())) {
      db.categories.push({
        _id: generateId(),
        name: product.category,
        slug: product.category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
        productCount: 0,
        createdAt: new Date().toISOString(),
      });
    }
    if (!db.brands.some((brand) => brand.name.toLowerCase() === product.brand.toLowerCase())) {
      db.brands.push({
        _id: generateId(),
        name: product.brand,
        slug: product.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
        createdAt: new Date().toISOString(),
      });
    }
  }
  const productsBySku = new Map<string, IProduct>();
  for (const product of db.products) {
    const key = product.sku.trim().toUpperCase() || product._id;
    const current = productsBySku.get(key);
    if (
      !current ||
      new Date(product.updatedAt || product.createdAt || 0).getTime() >=
        new Date(current.updatedAt || current.createdAt || 0).getTime()
    ) {
      productsBySku.set(key, product);
    }
  }
  const migrationProducts = [...productsBySku.values()];

  const mongo = await connectDB();
  if (!mongo) return null;

  if (!DATABASE_WRITES_LOCKED && migrationProducts.length) {
    await Product.bulkWrite(
      migrationProducts.map((product) => {
        const { _id, ...fields } = product;
        return {
          updateOne: {
            filter: { $or: [{ productId: _id }, { sku: product.sku }] },
            update: {
              $set: { productId: _id },
              $setOnInsert: fields,
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
  if (!DATABASE_WRITES_LOCKED && db.categories.length) {
    await Category.bulkWrite(
      db.categories.map((category) => {
        const { _id, ...fields } = category;
        return {
          updateOne: {
            filter: { $or: [{ categoryId: _id }, { slug: category.slug }] },
            update: {
              $set: { categoryId: _id },
              $setOnInsert: fields,
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
  if (!DATABASE_WRITES_LOCKED && db.brands.length) {
    await Brand.bulkWrite(
      db.brands.map((brand) => {
        const { _id, ...fields } = brand;
        return {
          updateOne: {
            filter: { $or: [{ brandId: _id }, { slug: brand.slug }] },
            update: {
              $set: { brandId: _id },
              $setOnInsert: fields,
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }

  db.products = (await Product.find({}).lean()).map(mongoProductToRecord);
  db.categories = (await Category.find({}).lean()).map(mongoCategoryToRecord);
  db.brands = (await Brand.find({}).lean()).map(mongoBrandToRecord);

  return mongo;
}

async function persistMongoProducts(products: IProduct[]) {
  if (DATABASE_WRITES_LOCKED || !(await connectDB()) || products.length === 0) return;
  await Product.bulkWrite(
    products.map((product) => {
      const { _id, ...fields } = product;
      return {
        updateOne: {
          filter: { productId: _id },
          update: {
            $set: {
              ...fields,
              productId: _id,
              updatedAt: new Date(),
            },
            $setOnInsert: { createdAt: product.createdAt ? new Date(product.createdAt) : new Date() },
          },
          upsert: true,
          timestamps: false,
        },
      };
    })
  );
}

async function ensureMongoCategory(name: string, description?: string) {
  const normalizedName = name.trim();
  if (!normalizedName) return;
  const slug = normalizedName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const category: ICategory = {
    _id: generateId(),
    name: normalizedName,
    slug,
    description,
    productCount: 0,
    createdAt: new Date().toISOString(),
  };
  const db = ensureDB();
  if (!db.categories.some((item) => item.name.toLowerCase() === normalizedName.toLowerCase())) {
    db.categories.push(category);
  }
  if (!DATABASE_WRITES_LOCKED && (await connectDB())) {
    await Category.updateOne(
      { slug },
      (() => {
        const { _id, ...fields } = category;
        return {
          $setOnInsert: {
            ...fields,
            categoryId: _id,
            createdAt: category.createdAt ? new Date(category.createdAt) : new Date(),
          },
        };
      })(),
      { upsert: true, timestamps: false }
    );
  }
}

async function ensureMongoBrand(name: string, description?: string) {
  const normalizedName = name.trim();
  if (!normalizedName) return;
  const slug = normalizedName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const brand: IBrand = {
    _id: generateId(),
    name: normalizedName,
    slug,
    description,
    createdAt: new Date().toISOString(),
  };
  const db = ensureDB();
  if (!db.brands.some((item) => item.name.toLowerCase() === normalizedName.toLowerCase())) {
    db.brands.push(brand);
  }
  if (!DATABASE_WRITES_LOCKED && (await connectDB())) {
    await Brand.updateOne(
      { slug },
      (() => {
        const { _id, ...fields } = brand;
        return {
          $setOnInsert: {
            ...fields,
            brandId: _id,
            createdAt: brand.createdAt ? new Date(brand.createdAt) : new Date(),
          },
        };
      })(),
      { upsert: true, timestamps: false }
    );
  }
}

type MongoCustomerRecord = Omit<ICustomer, "_id" | "createdAt" | "updatedAt"> & {
  customerId?: string;
  _id?: { toString(): string };
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

type MongoLedgerRecord = Omit<ICustomerLedgerEntry, "_id" | "createdAt"> & {
  ledgerEntryId?: string;
  _id?: { toString(): string };
  createdAt?: Date | string;
};

type MongoPaymentRecord = Omit<IPayment, "_id" | "createdAt"> & {
  paymentId?: string;
  _id?: { toString(): string };
  createdAt?: Date | string;
};

type MongoSaleRecord = Omit<ISale, "_id" | "createdAt" | "saleDate" | "dueDate"> & {
  saleId?: string;
  _id?: { toString(): string };
  saleDate?: Date | string;
  dueDate?: Date | string;
  createdAt?: Date | string;
};

function mongoCustomerToRecord(customer: MongoCustomerRecord): ICustomer {
  const { _id, customerId, createdAt, updatedAt, ...fields } = customer;
  return {
    ...fields,
    _id: customerId || String(_id),
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : new Date().toISOString(),
  };
}

function mongoLedgerToRecord(entry: MongoLedgerRecord): ICustomerLedgerEntry {
  const { _id, ledgerEntryId, createdAt, ...fields } = entry;
  return {
    ...fields,
    _id: ledgerEntryId || String(_id),
    date: new Date(entry.date).toISOString(),
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
  };
}

function mongoPaymentToRecord(payment: MongoPaymentRecord): IPayment {
  const { _id, paymentId, createdAt, ...fields } = payment;
  return {
    ...fields,
    _id: paymentId || String(_id),
    date: new Date(payment.date).toISOString(),
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
  };
}

function mongoSaleToRecord(sale: MongoSaleRecord): ISale {
  const { _id, saleId, createdAt, saleDate, dueDate, ...fields } = sale;
  return {
    ...fields,
    _id: saleId || String(_id),
    saleDate: saleDate ? new Date(saleDate).toISOString() : new Date().toISOString(),
    dueDate: dueDate ? new Date(dueDate).toISOString() : undefined,
    createdAt: createdAt ? new Date(createdAt).toISOString() : new Date().toISOString(),
  };
}

async function persistMongoSales(sales: ISale[]) {
  if (DATABASE_WRITES_LOCKED || !(await connectDB()) || sales.length === 0) return;

  await Sale.bulkWrite(
    sales.map((sale) => {
      const { _id, createdAt, saleDate, dueDate, ...fields } = sale;
      return {
        updateOne: {
          filter: { $or: [{ saleId: _id }, { invoiceNumber: sale.invoiceNumber }] },
          update: {
            $set: {
              ...fields,
              saleId: _id,
              saleDate: saleDate ? new Date(saleDate) : new Date(),
              dueDate: dueDate ? new Date(dueDate) : undefined,
              updatedAt: new Date(),
            },
            $setOnInsert: {
              createdAt: createdAt ? new Date(createdAt) : new Date(),
            },
          },
          upsert: true,
          timestamps: false,
        },
      };
    })
  );
}

function parseBillNotes(notes?: string): { totalAmount: number; paidAmount: number } {
  const totalMatch = notes?.match(/Total bill:\s*Rs\.?\s*([\d.]+)/i);
  const paidMatch = notes?.match(/Cash paid:\s*Rs\.?\s*([\d.]+)/i);
  return {
    totalAmount: totalMatch ? Number(totalMatch[1]) || 0 : 0,
    paidAmount: paidMatch ? Number(paidMatch[1]) || 0 : 0,
  };
}

/** Rebuild missing sale rows from Khata ledger so invoices appear in Sales + popup. */
function ensureSalesFromLedger(db: DatabaseSchema) {
  const existing = new Set(db.sales.map((s) => s.invoiceNumber));
  const customersById = new Map(db.customers.map((c) => [c._id, c]));

  for (const entry of db.ledgerEntries) {
    if (entry.type !== "PURCHASE" || !entry.invoiceNumber) continue;
    if (existing.has(entry.invoiceNumber)) continue;

    const customer = entry.customerId ? customersById.get(entry.customerId) : undefined;
    const parsed = parseBillNotes(entry.notes);
    const totalAmount = parsed.totalAmount || entry.debit || 0;
    const paidAmount = parsed.paidAmount || 0;
    const remainingAmount = Math.max(0, preciseSubtract(totalAmount, paidAmount));
    const paymentStatus: ISale["paymentStatus"] =
      remainingAmount <= 0 ? "Paid" : paidAmount > 0 ? "Partially Paid" : "Unpaid";

    db.sales.push({
      _id: generateId(),
      invoiceNumber: entry.invoiceNumber,
      customerId: entry.customerId,
      customerName: customer?.name || "Credit Customer",
      customerPhone: customer?.phone,
      items: [],
      subtotal: totalAmount,
      discount: 0,
      totalAmount,
      paidAmount,
      remainingAmount: remainingAmount || entry.debit || 0,
      paymentMethod: remainingAmount > 0 ? "Credit / Udhaar" : "Cash",
      paymentStatus,
      saleDate: entry.date,
      notes: "Recovered from Khata ledger (item details unavailable in old record)",
      customFields: { recoveredFromLedger: true },
      isReturned: false,
      createdAt: entry.createdAt || entry.date,
    });
    existing.add(entry.invoiceNumber);
  }
}

async function syncMongoSalesToLocal() {
  const db = ensureDB();
  const mongo = await connectDB();

  // Even without Mongo, rebuild any sales missing from ledger invoice refs
  if (!mongo) {
    ensureSalesFromLedger(db);
    saveDB();
    return null;
  }

  // Push any local-only sales up first so Vercel/local stay in sync
  if (db.sales.length) {
    await persistMongoSales(db.sales);
  }

  const mongoSales = (await Sale.find({}).lean()) as MongoSaleRecord[];
  const byInvoice = new Map<string, ISale>();
  for (const sale of db.sales) {
    byInvoice.set(sale.invoiceNumber, sale);
  }
  for (const record of mongoSales) {
    const mapped = mongoSaleToRecord(record);
    // Prefer records that still have line items over empty ledger stubs
    const prev = byInvoice.get(mapped.invoiceNumber);
    if (!prev || (mapped.items?.length && !prev.items?.length)) {
      byInvoice.set(mapped.invoiceNumber, mapped);
    } else if (!mapped.items?.length && prev.items?.length) {
      byInvoice.set(mapped.invoiceNumber, prev);
    } else {
      byInvoice.set(mapped.invoiceNumber, mapped);
    }
  }
  db.sales = Array.from(byInvoice.values());
  ensureSalesFromLedger(db);
  db.sales.sort((a, b) => new Date(b.saleDate).getTime() - new Date(a.saleDate).getTime());

  // Persist recovered stubs so they show on Sales Invoices across deploys
  if (db.sales.length) {
    await persistMongoSales(db.sales);
  }
  saveDB();
  return mongo;
}

async function persistMongoCustomerData(
  customers: ICustomer[],
  entries: ICustomerLedgerEntry[] = [],
  payments: IPayment[] = []
) {
  if (DATABASE_WRITES_LOCKED || !(await connectDB())) return;

  if (customers.length) {
    await Customer.bulkWrite(
      customers.map((customer) => {
        const { _id, createdAt, updatedAt: _updatedAt, ...fields } = customer;
        return {
          updateOne: {
            filter: { customerId: _id },
            update: {
              $set: { ...fields, updatedAt: new Date() },
              $setOnInsert: {
                customerId: _id,
                createdAt: createdAt ? new Date(createdAt) : new Date(),
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
  if (entries.length) {
    await CustomerLedgerEntry.bulkWrite(
      entries.map((entry) => {
        const { _id, createdAt, ...fields } = entry;
        return {
          updateOne: {
            filter: { ledgerEntryId: _id },
            update: {
              $setOnInsert: {
                ...fields,
                ledgerEntryId: _id,
                createdAt: createdAt ? new Date(createdAt) : new Date(),
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
  if (payments.length) {
    await Payment.bulkWrite(
      payments.map((payment) => {
        const { _id, createdAt, ...fields } = payment;
        return {
          updateOne: {
            filter: { $or: [{ paymentId: _id }, { paymentNumber: payment.paymentNumber }] },
            update: {
              $set: { paymentId: _id },
              $setOnInsert: {
                ...fields,
                createdAt: createdAt ? new Date(createdAt) : new Date(),
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
}

async function syncMongoCustomersToLocal() {
  const db = ensureDB();
  const mongo = await connectDB();
  if (!mongo) return null;

  const customersByPhone = new Map<string, ICustomer>();
  for (const customer of db.customers) {
    const key = customer.phone.trim();
    if (key && !customersByPhone.has(key)) customersByPhone.set(key, customer);
  }
  const legacyCustomers = [...customersByPhone.values()];
  if (!DATABASE_WRITES_LOCKED && legacyCustomers.length) {
    await Customer.bulkWrite(
      legacyCustomers.map((customer) => {
        const { _id, createdAt, updatedAt, ...fields } = customer;
        return {
          updateOne: {
            filter: { $or: [{ customerId: _id }, { phone: customer.phone }] },
            update: {
              $setOnInsert: {
                ...fields,
                customerId: _id,
                createdAt: createdAt ? new Date(createdAt) : new Date(),
                updatedAt: updatedAt ? new Date(updatedAt) : new Date(),
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
  if (!DATABASE_WRITES_LOCKED && db.ledgerEntries.length) {
    await CustomerLedgerEntry.bulkWrite(
      db.ledgerEntries.map((entry) => {
        const { _id, createdAt, ...fields } = entry;
        return {
          updateOne: {
            filter: { ledgerEntryId: _id },
            update: {
              $setOnInsert: {
                ...fields,
                ledgerEntryId: _id,
                createdAt: createdAt ? new Date(createdAt) : new Date(),
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }
  if (!DATABASE_WRITES_LOCKED && db.payments.length) {
    await Payment.bulkWrite(
      db.payments.map((payment) => {
        const { _id, createdAt, ...fields } = payment;
        return {
          updateOne: {
            filter: { $or: [{ paymentId: _id }, { paymentNumber: payment.paymentNumber }] },
            update: {
              $setOnInsert: {
                ...fields,
                paymentId: _id,
                createdAt: createdAt ? new Date(createdAt) : new Date(),
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      })
    );
  }

  db.customers = (await Customer.find({}).lean()).map(mongoCustomerToRecord);
  db.ledgerEntries = (await CustomerLedgerEntry.find({}).lean()).map(mongoLedgerToRecord);
  db.payments = (await Payment.find({}).lean()).map(mongoPaymentToRecord);
  return mongo;
}

// ==========================================
// SEEDING INITIAL DATA
// ==========================================
export async function seedInitialDatabase() {
  const db = ensureDB();
  if (DATABASE_WRITES_LOCKED) return db;

  if (db.admins.length === 0) {
    const adminPasswordHash = await hashPassword("admin123");
    db.admins.push({
      _id: generateId(),
      name: "Dilshad Khan",
      email: "dilshad@gmail.com",
      passwordHash: adminPasswordHash,
      role: "admin",
      mustChangePassword: true,
      securityQuestion: "What is your shop name?",
      securityAnswerHash: await hashPassword("dilshad mobile parts"),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    saveDB();
  }

  return db;
}

// ==========================================
// ADMIN USER SERVICES
// ==========================================
export async function getAdminByEmail(email: string): Promise<IAdmin | null> {
  const db = ensureDB();
  return db.admins.find((a) => a.email.toLowerCase() === email.toLowerCase().trim()) || null;
}

export async function updateAdminPassword(adminId: string, newPasswordHash: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  const admin = db.admins.find((a) => a._id === adminId);
  if (!admin) return false;

  admin.passwordHash = newPasswordHash;
  admin.mustChangePassword = false;
  admin.updatedAt = new Date().toISOString();
  saveDB();
  return true;
}

export async function updateAdminProfile(adminId: string, name: string, email: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  const admin = db.admins.find((a) => a._id === adminId);
  if (!admin) return false;

  admin.name = name;
  admin.email = email;
  admin.updatedAt = new Date().toISOString();
  saveDB();
  return true;
}

// ==========================================
// PRODUCTS & INVENTORY SERVICES
// ==========================================
export async function getProducts(options?: {
  search?: string;
  category?: string;
  brand?: string;
  lowStock?: boolean;
  outOfStock?: boolean;
}): Promise<IProduct[]> {
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  let list = db.products.filter((p) => !p.isArchived);

  if (options?.category && options.category !== "All") {
    list = list.filter((p) => p.category.toLowerCase() === options.category!.toLowerCase());
  }
  if (options?.brand && options.brand !== "All") {
    list = list.filter((p) => p.brand.toLowerCase() === options.brand!.toLowerCase());
  }
  if (options?.lowStock) {
    list = list.filter((p) => p.currentStock > 0 && p.currentStock <= p.minStockAlert);
  }
  if (options?.outOfStock) {
    list = list.filter((p) => p.currentStock <= 0);
  }
  if (options?.search) {
    const q = options.search.toLowerCase().trim();
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.modelCompatibility && p.modelCompatibility.toLowerCase().includes(q))
    );
  }

  return list;
}

export async function getProductById(id: string): Promise<IProduct | null> {
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  return db.products.find((p) => p._id === id) || null;
}

export async function createProduct(productData: Omit<IProduct, "_id" | "createdAt" | "updatedAt">): Promise<IProduct> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const normalizedSku = productData.sku.trim().toUpperCase();
  if (db.products.some((product) => product.sku.trim().toUpperCase() === normalizedSku)) {
    throw new Error(`SKU '${normalizedSku}' is already assigned to a product.`);
  }
  await ensureMongoCategory(productData.category);
  await ensureMongoBrand(productData.brand);
  const newProduct: IProduct = {
    _id: generateId(),
    ...productData,
    currentStock: Number(productData.currentStock) || 0,
    purchasePrice: Number(productData.purchasePrice) || 0,
    sellingPrice: Number(productData.sellingPrice) || 0,
    wholesalePrice: Number(productData.wholesalePrice) || 0,
    minStockAlert: Number(productData.minStockAlert) || 5,
    images: productData.images || [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const mongo = await connectDB();
  if (mongo) {
    const { _id, createdAt: _createdAt, updatedAt: _updatedAt, ...fields } = newProduct;
    await Product.create({ ...fields, productId: _id });
  }

  db.products.push(newProduct);

  if (newProduct.currentStock > 0) {
    db.inventoryMovements.push({
      _id: generateId(),
      productId: newProduct._id,
      productName: newProduct.name,
      sku: newProduct.sku,
      type: "PURCHASE",
      quantityChange: newProduct.currentStock,
      previousStock: 0,
      newStock: newProduct.currentStock,
      reason: "Initial Product Creation Stock",
      performedBy: "Admin",
      createdAt: new Date().toISOString(),
    });
  }

  saveDB();
  return newProduct;
}

export async function updateProduct(id: string, updates: Partial<IProduct>): Promise<IProduct | null> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const index = db.products.findIndex((p) => p._id === id);
  if (index === -1) return null;

  const current = db.products[index];
  const updated = {
    ...current,
    ...updates,
    updatedAt: new Date().toISOString(),
  };

  db.products[index] = updated;
  if (updated.category) await ensureMongoCategory(updated.category);
  if (updated.brand) await ensureMongoBrand(updated.brand);
  saveDB();
  await persistMongoProducts([updated]);
  return updated;
}

export async function deleteProduct(id: string, softDelete = true): Promise<boolean> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const prod = db.products.find((p) => p._id === id);
  if (!prod) return false;

  if (softDelete) {
    prod.isArchived = true;
    prod.updatedAt = new Date().toISOString();
  } else {
    db.products = db.products.filter((p) => p._id !== id);
  }

  saveDB();
  if (softDelete) await persistMongoProducts([prod]);
  else if (await connectDB()) await Product.deleteOne({ productId: id });
  return true;
}

// Adjust stock (Damage, Loss, Return, Manual correction)
export async function adjustStock(
  productId: string,
  quantityChange: number,
  type: "DAMAGE" | "LOST" | "ADJUSTMENT" | "SALE_RETURN" | "PURCHASE_RETURN",
  reason: string,
  performedBy = "Admin"
): Promise<{ success: boolean; newStock?: number; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const prod = db.products.find((p) => p._id === productId);
  if (!prod) return { success: false, error: "Product not found" };

  const previousStock = prod.currentStock;
  const newStock = previousStock + quantityChange;

  if (newStock < 0 && !db.settings.allowNegativeStock) {
    return { success: false, error: "Adjustment would result in negative stock." };
  }

  prod.currentStock = newStock;
  prod.updatedAt = new Date().toISOString();

  db.inventoryMovements.push({
    _id: generateId(),
    productId: prod._id,
    productName: prod.name,
    sku: prod.sku,
    type,
    quantityChange,
    previousStock,
    newStock,
    reason,
    performedBy,
    createdAt: new Date().toISOString(),
  });

  saveDB();
  await persistMongoProducts([prod]);
  return { success: true, newStock };
}

// ==========================================
// CATEGORIES & BRANDS
// ==========================================
export async function getCategories(): Promise<ICategory[]> {
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  // Recalculate live product count
  return db.categories.map((c) => {
    const count = db.products.filter((p) => !p.isArchived && p.category.toLowerCase() === c.name.toLowerCase()).length;
    return { ...c, productCount: count };
  });
}

export async function createCategory(name: string, description?: string): Promise<ICategory> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const newCat: ICategory = {
    _id: generateId(),
    name: name.trim(),
    slug,
    description,
    productCount: 0,
    createdAt: new Date().toISOString(),
  };
  const existing = db.categories.find((category) => category.name.toLowerCase() === name.trim().toLowerCase());
  if (existing) return existing;
  db.categories.push(newCat);
  saveDB();
  if (await connectDB()) {
    const { _id, ...fields } = newCat;
    await Category.updateOne(
      { slug },
      { $setOnInsert: { ...fields, categoryId: _id } },
      { upsert: true }
    );
  }
  return newCat;
}

export async function deleteCategory(id: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  db.categories = db.categories.filter((c) => c._id !== id);
  saveDB();
  if (await connectDB()) await Category.deleteOne({ categoryId: id });
  return true;
}

export async function getBrands(): Promise<IBrand[]> {
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  return db.brands;
}

export async function createBrand(name: string, description?: string): Promise<IBrand> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const newBrand: IBrand = {
    _id: generateId(),
    name: name.trim(),
    slug,
    description,
    createdAt: new Date().toISOString(),
  };
  const existing = db.brands.find((brand) => brand.name.toLowerCase() === name.trim().toLowerCase());
  if (existing) return existing;
  db.brands.push(newBrand);
  saveDB();
  if (await connectDB()) {
    const { _id, ...fields } = newBrand;
    await Brand.updateOne(
      { slug },
      { $setOnInsert: { ...fields, brandId: _id } },
      { upsert: true }
    );
  }
  return newBrand;
}

export async function deleteBrand(id: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  db.brands = db.brands.filter((b) => b._id !== id);
  saveDB();
  if (await connectDB()) await Brand.deleteOne({ brandId: id });
  return true;
}

// ==========================================
// SUPPLIERS & PURCHASES
// ==========================================
async function seedMongoSuppliersFromLocalFile() {
  const mongo = await connectDB();
  if (!mongo) return null;

  const db = ensureDB();
  if (!DATABASE_WRITES_LOCKED && db.suppliers.length > 0) {
    await Supplier.bulkWrite(
      db.suppliers.map((supplier) => ({
        updateOne: {
          filter: { supplierId: supplier._id },
          update: {
            $setOnInsert: toMongoSupplierRecord(supplier),
          },
          upsert: true,
        },
      })),
      { ordered: false }
    );
  }

  return mongo;
}

function toSupplierRecord(value: Record<string, unknown>): ISupplier {
  const { _id, supplierId, ...supplier } = value;
  return {
    ...supplier,
    _id: String(supplierId || _id),
  } as ISupplier;
}

function toMongoSupplierRecord(supplier: ISupplier) {
  const { _id, ...supplierData } = supplier;
  return { supplierId: _id, ...supplierData };
}

export async function getSuppliers(): Promise<ISupplier[]> {
  const mongo = await seedMongoSuppliersFromLocalFile();
  if (mongo) {
    const suppliers = await Supplier.find({ isArchived: { $ne: true } }).sort({ createdAt: -1 }).lean();
    return suppliers.map((supplier) => toSupplierRecord(supplier as unknown as Record<string, unknown>));
  }

  const db = ensureDB();
  return db.suppliers.filter((supplier) => !supplier.isArchived);
}

export async function getSupplierById(id: string): Promise<ISupplier | null> {
  const mongo = await seedMongoSuppliersFromLocalFile();
  if (mongo) {
    const supplier = await Supplier.findOne({ supplierId: id, isArchived: { $ne: true } }).lean();
    return supplier
      ? toSupplierRecord(supplier as unknown as Record<string, unknown>)
      : null;
  }

  const db = ensureDB();
  return db.suppliers.find((s) => s._id === id && !s.isArchived) || null;
}

export async function createSupplier(data: Omit<ISupplier, "_id" | "createdAt" | "totalPurchased" | "totalPaid" | "outstandingBalance">): Promise<ISupplier> {
  assertDatabaseWritesAllowed();
  const mongo = await seedMongoSuppliersFromLocalFile();
  const db = ensureDB();
  const opening = Number(data.openingBalance) || 0;
  const newSup: ISupplier = {
    _id: generateId(),
    ...data,
    openingBalance: opening,
    totalPurchased: 0,
    totalPaid: 0,
    outstandingBalance: opening,
    createdAt: new Date().toISOString(),
  };
  if (mongo) {
    const created = await Supplier.create(toMongoSupplierRecord(newSup));
    return toSupplierRecord(created.toObject() as unknown as Record<string, unknown>);
  }

  db.suppliers.push(newSup);
  saveDB();
  return newSup;
}

export async function archiveSupplier(id: string): Promise<{ success: boolean; error?: string }> {
  assertDatabaseWritesAllowed();
  const mongo = await seedMongoSuppliersFromLocalFile();
  if (mongo) {
    const result = await Supplier.updateOne(
      { supplierId: id, isArchived: { $ne: true } },
      { $set: { isArchived: true } }
    );
    if (result.matchedCount === 0) return { success: false, error: "Supplier not found." };
    return { success: true };
  }

  const db = ensureDB();
  const supplier = db.suppliers.find((item) => item._id === id);
  if (!supplier) return { success: false, error: "Supplier not found." };
  if (supplier.isArchived) return { success: false, error: "Supplier is already archived." };

  supplier.isArchived = true;
  saveDB();
  return { success: true };
}

export async function getPurchases(): Promise<IPurchase[]> {
  const db = ensureDB();
  return [...db.purchases].sort((a, b) => new Date(b.purchaseDate).getTime() - new Date(a.purchaseDate).getTime());
}

export async function createPurchase(purchaseData: {
  supplierId: string;
  items: {
    productId: string;
    quantity: number;
    unitPurchasePrice: number;
    unitSellingPrice?: number;
  }[];
  transportationCost?: number;
  otherCosts?: number;
  paidAmount: number;
  paymentMethod: string;
  notes?: string;
  customFields?: Record<string, any>;
}): Promise<{ success: boolean; purchase?: IPurchase; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  const db = ensureDB();
  const supplier = await getSupplierById(purchaseData.supplierId);
  if (!supplier) return { success: false, error: "Supplier not found." };

  const invoiceNumber = generateInvoiceNumber("PUR");
  let subtotal = 0;
  const processedItems = [];

  for (const item of purchaseData.items) {
    const prod = db.products.find((p) => p._id === item.productId);
    if (!prod) return { success: false, error: `Product ID ${item.productId} not found.` };

    const qty = Number(item.quantity) || 1;
    const unitPrice = Number(item.unitPurchasePrice) || prod.purchasePrice;
    const totalCost = preciseMultiply(qty, unitPrice);
    subtotal = preciseAdd(subtotal, totalCost);

    // Update product stock and purchase price
    const prevStock = prod.currentStock;
    prod.currentStock = prevStock + qty;
    prod.purchasePrice = unitPrice;
    if (item.unitSellingPrice && item.unitSellingPrice > 0) {
      prod.sellingPrice = item.unitSellingPrice;
    }
    prod.updatedAt = new Date().toISOString();

    // Inventory movement
    db.inventoryMovements.push({
      _id: generateId(),
      productId: prod._id,
      productName: prod.name,
      sku: prod.sku,
      type: "PURCHASE",
      quantityChange: qty,
      previousStock: prevStock,
      newStock: prod.currentStock,
      reason: `Stock Purchase Invoice #${invoiceNumber}`,
      referenceId: invoiceNumber,
      performedBy: "Admin",
      createdAt: new Date().toISOString(),
    });

    processedItems.push({
      productId: prod._id,
      productName: prod.name,
      sku: prod.sku,
      quantity: qty,
      unitPurchasePrice: unitPrice,
      totalCost,
      unitSellingPrice: item.unitSellingPrice || prod.sellingPrice,
    });
  }

  const transCost = Number(purchaseData.transportationCost) || 0;
  const otherCost = Number(purchaseData.otherCosts) || 0;
  const totalAmount = preciseAdd(subtotal, transCost, otherCost);
  const paid = Number(purchaseData.paidAmount) || 0;
  const balance = preciseSubtract(totalAmount, paid);

  // Update Supplier Balances
  if (await connectDB()) {
    await Supplier.updateOne(
      { supplierId: supplier._id },
      {
        $inc: {
          totalPurchased: totalAmount,
          totalPaid: paid,
          outstandingBalance: balance,
        },
      }
    );
  } else {
    supplier.totalPurchased = preciseAdd(supplier.totalPurchased, totalAmount);
    supplier.totalPaid = preciseAdd(supplier.totalPaid, paid);
    supplier.outstandingBalance = preciseAdd(supplier.outstandingBalance, balance);
  }

  const newPurchase: IPurchase = {
    _id: generateId(),
    invoiceNumber,
    supplierId: supplier._id,
    supplierName: supplier.name,
    purchaseDate: new Date().toISOString(),
    items: processedItems,
    transportationCost: transCost,
    otherCosts: otherCost,
    subtotal,
    totalAmount,
    paidAmount: paid,
    balanceAmount: balance,
    paymentMethod: purchaseData.paymentMethod || "Cash",
    status: "Received",
    notes: purchaseData.notes,
    customFields: purchaseData.customFields || {},
    createdAt: new Date().toISOString(),
  };

  db.purchases.push(newPurchase);

  // Record payment if paid > 0
  if (paid > 0) {
    db.payments.push({
      _id: generateId(),
      paymentNumber: generateInvoiceNumber("PAY"),
      type: "SUPPLIER_PAYMENT",
      supplierId: supplier._id,
      supplierName: supplier.name,
      amount: paid,
      paymentMethod: purchaseData.paymentMethod,
      date: new Date().toISOString(),
      reference: `Purchase Invoice #${invoiceNumber}`,
      receivedBy: "Admin",
      createdAt: new Date().toISOString(),
    });
  }

  saveDB();
  await persistMongoProducts(db.products);
  return { success: true, purchase: newPurchase };
}

// ==========================================
// SALES & POS SYSTEM
// ==========================================
export async function getSales(options?: {
  startDate?: string;
  endDate?: string;
  customerId?: string;
  search?: string;
  paymentStatus?: string;
}): Promise<ISale[]> {
  // Customers/ledger first so missing invoices can be rebuilt from Khata
  await syncMongoCustomersToLocal();
  await syncMongoSalesToLocal();
  const db = ensureDB();
  let list = [...db.sales];

  if (options?.customerId) {
    list = list.filter((s) => s.customerId === options.customerId);
  }
  if (options?.paymentStatus && options.paymentStatus !== "All") {
    list = list.filter((s) => s.paymentStatus === options.paymentStatus);
  }
  if (options?.startDate) {
    const start = new Date(options.startDate).getTime();
    list = list.filter((s) => new Date(s.saleDate).getTime() >= start);
  }
  if (options?.endDate) {
    const end = new Date(options.endDate).getTime();
    list = list.filter((s) => new Date(s.saleDate).getTime() <= end);
  }
  if (options?.search) {
    const q = options.search.toLowerCase().trim();
    const qDigits = q.replace(/\D/g, "").replace(/^92/, "").replace(/^0/, "");
    const matchedCustomerIds = new Set(
      db.customers
        .filter((c) => {
          const phoneDigits = c.phone.replace(/\D/g, "").replace(/^92/, "").replace(/^0/, "");
          return (
            c.name.toLowerCase().includes(q) ||
            c.phone.toLowerCase().includes(q) ||
            (!!qDigits && (phoneDigits.includes(qDigits) || qDigits.includes(phoneDigits)))
          );
        })
        .map((c) => c._id)
    );
    list = list.filter((s) => {
      if (s.invoiceNumber.toLowerCase().includes(q)) return true;
      if (s.customerName.toLowerCase().includes(q)) return true;
      if (s.customerPhone && s.customerPhone.toLowerCase().includes(q)) return true;
      if (s.customerId && matchedCustomerIds.has(s.customerId)) return true;
      if (qDigits && s.customerPhone) {
        const saleDigits = s.customerPhone.replace(/\D/g, "").replace(/^92/, "").replace(/^0/, "");
        if (saleDigits.includes(qDigits) || qDigits.includes(saleDigits)) return true;
      }
      return false;
    });
  }

  return list.sort((a, b) => new Date(b.saleDate).getTime() - new Date(a.saleDate).getTime());
}

export async function getSaleById(id: string): Promise<ISale | null> {
  await syncMongoSalesToLocal();
  const db = ensureDB();
  return db.sales.find((s) => s._id === id || s.invoiceNumber === id) || null;
}

export async function createSale(saleData: {
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  items: {
    productId: string;
    quantity: number;
    unitSellingPrice?: number;
    discount?: number;
  }[];
  overallDiscount?: number;
  paidAmount: number;
  paymentMethod: string;
  mixedDetails?: {
    cashAmount?: number;
    onlineAmount?: number;
    creditAmount?: number;
    onlineMethod?: string;
  };
  dueDate?: string;
  notes?: string;
  customFields?: Record<string, any>;
}): Promise<{ success: boolean; sale?: ISale; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  const invoiceNumber = generateInvoiceNumber("INV");
  let subtotal = 0;
  const processedItems: ISaleItem[] = [];

  // 1. Validate all stock availability first (Atomic check)
  for (const item of saleData.items) {
    const prod = db.products.find((p) => p._id === item.productId);
    if (!prod) {
      return { success: false, error: `Product ID ${item.productId} not found.` };
    }
    const qty = Number(item.quantity) || 1;
    if (prod.currentStock < qty && !db.settings.allowNegativeStock) {
      return {
        success: false,
        error: `Insufficient stock for '${prod.name}'. Available: ${prod.currentStock}, Requested: ${qty}.`,
      };
    }
  }

  // 2. Process Items, calculate amounts and deduct stock
  for (const item of saleData.items) {
    const prod = db.products.find((p) => p._id === item.productId)!;
    const qty = Number(item.quantity) || 1;
    const unitPrice = item.unitSellingPrice !== undefined ? Number(item.unitSellingPrice) : prod.sellingPrice;
    const itemDiscount = Number(item.discount) || 0;
    const lineTotal = preciseSubtract(preciseMultiply(qty, unitPrice), itemDiscount);

    subtotal = preciseAdd(subtotal, lineTotal);

    // Snapshot exact purchase cost at moment of sale for accurate COGS
    const unitPurchaseCost = prod.purchasePrice;

    // Deduct stock atomically
    const prevStock = prod.currentStock;
    prod.currentStock = prevStock - qty;
    prod.updatedAt = new Date().toISOString();

    // Inventory movement audit
    db.inventoryMovements.push({
      _id: generateId(),
      productId: prod._id,
      productName: prod.name,
      sku: prod.sku,
      type: "SALE",
      quantityChange: -qty,
      previousStock: prevStock,
      newStock: prod.currentStock,
      reason: `Sale Invoice #${invoiceNumber}`,
      referenceId: invoiceNumber,
      performedBy: "Admin",
      createdAt: new Date().toISOString(),
    });

    processedItems.push({
      productId: prod._id,
      productName: prod.name,
      sku: prod.sku,
      quantity: qty,
      unitPurchaseCost,
      unitSellingPrice: unitPrice,
      discount: itemDiscount,
      total: lineTotal,
    });
  }

  const overallDiscount = Number(saleData.overallDiscount) || 0;
  const totalAmount = Math.max(0, preciseSubtract(subtotal, overallDiscount));
  const paidAmount = Number(saleData.paidAmount) || 0;
  const remainingAmount = Math.max(0, preciseSubtract(totalAmount, paidAmount));

  // Determine Payment Status
  let paymentStatus: ISale["paymentStatus"] = "Paid";
  if (paidAmount === 0) {
    paymentStatus = "Unpaid";
  } else if (remainingAmount > 0) {
    paymentStatus = "Partially Paid";
  }

  // Handle Customer Digital Khata
  const ledgerStart = db.ledgerEntries.length;
  const paymentStart = db.payments.length;
  let customer: ICustomer | undefined;
  if (saleData.customerId) {
    customer = db.customers.find((c) => c._id === saleData.customerId);
  } else if (saleData.customerName && saleData.customerPhone) {
    // Check if customer exists by phone
    customer = db.customers.find((c) => c.phone.trim() === saleData.customerPhone?.trim());
    if (!customer) {
      // Auto-create customer
      customer = {
        _id: generateId(),
        name: saleData.customerName.trim(),
        phone: saleData.customerPhone.trim(),
        openingBalance: 0,
        totalPurchases: 0,
        totalPayments: 0,
        outstandingBalance: 0,
        status: "Active",
        createdAt: new Date().toISOString(),
      };
      db.customers.push(customer);
    }
  }

  // Update Customer Ledger & Outstanding if customer exists
  if (customer) {
    customer.totalPurchases = preciseAdd(customer.totalPurchases, totalAmount);
    customer.totalPayments = preciseAdd(customer.totalPayments, paidAmount);

    if (remainingAmount > 0) {
      // Debit ledger entry (amount customer owes)
      const prevBal = customer.outstandingBalance;
      customer.outstandingBalance = preciseAdd(prevBal, remainingAmount);
      customer.status = "Active";

      db.ledgerEntries.push({
        _id: generateId(),
        customerId: customer._id,
        date: new Date().toISOString(),
        type: "PURCHASE",
        referenceType: "SALE",
        invoiceNumber,
        description: `Sale Invoice #${invoiceNumber} (Credit Udhaar Amount)`,
        debit: remainingAmount,
        credit: 0,
        balanceAfter: customer.outstandingBalance,
        notes: `Total bill: Rs. ${totalAmount}, Cash paid: Rs. ${paidAmount}`,
        createdAt: new Date().toISOString(),
      });
    }

    if (paidAmount > 0) {
      customer.lastPaymentDate = new Date().toISOString();
      if (customer.outstandingBalance === 0) {
        customer.status = "Settled";
      }
    }
  }

  // Create Sale record
  const newSale: ISale = {
    _id: generateId(),
    invoiceNumber,
    customerId: customer?._id,
    customerName: customer ? customer.name : (saleData.customerName || "Walk-in Customer"),
    customerPhone: customer ? customer.phone : saleData.customerPhone,
    items: processedItems,
    subtotal,
    discount: overallDiscount,
    totalAmount,
    paidAmount,
    remainingAmount,
    paymentMethod: saleData.paymentMethod || "Cash",
    mixedDetails: saleData.mixedDetails,
    paymentStatus,
    saleDate: new Date().toISOString(),
    dueDate: saleData.dueDate,
    notes: saleData.notes,
    customFields: saleData.customFields || {},
    isReturned: false,
    createdAt: new Date().toISOString(),
  };

  db.sales.push(newSale);

  // If cash/online paid, record payment receipt
  if (paidAmount > 0) {
    db.payments.push({
      _id: generateId(),
      paymentNumber: generateInvoiceNumber("PAY"),
      type: "CUSTOMER_PAYMENT",
      customerId: customer?._id,
      customerName: newSale.customerName,
      amount: paidAmount,
      paymentMethod: saleData.paymentMethod,
      date: new Date().toISOString(),
      reference: `Invoice #${invoiceNumber}`,
      receivedBy: "Admin",
      createdAt: new Date().toISOString(),
    });
  }

  saveDB();
  await persistMongoProducts(db.products);
  await persistMongoSales([newSale]);
  if (customer) {
    await persistMongoCustomerData(
      [customer],
      db.ledgerEntries.slice(ledgerStart),
      db.payments.slice(paymentStart)
    );
  }
  return { success: true, sale: newSale };
}

// Process Sale Return & Refund
export async function returnSale(
  saleId: string,
  returnReason: string
): Promise<{ success: boolean; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCatalogToLocal();
  await syncMongoCustomersToLocal();
  await syncMongoSalesToLocal();
  const db = ensureDB();
  const sale = db.sales.find((s) => s._id === saleId || s.invoiceNumber === saleId);
  if (!sale) return { success: false, error: "Sale invoice not found." };
  if (sale.isReturned) return { success: false, error: "This sale has already been returned." };

  // 1. Restore product inventory
  for (const item of sale.items) {
    const prod = db.products.find((p) => p._id === item.productId);
    if (prod) {
      const prevStock = prod.currentStock;
      prod.currentStock = prevStock + item.quantity;
      prod.updatedAt = new Date().toISOString();

      db.inventoryMovements.push({
        _id: generateId(),
        productId: prod._id,
        productName: prod.name,
        sku: prod.sku,
        type: "SALE_RETURN",
        quantityChange: item.quantity,
        previousStock: prevStock,
        newStock: prod.currentStock,
        reason: `Return of Sale Invoice #${sale.invoiceNumber} - ${returnReason}`,
        referenceId: sale.invoiceNumber,
        performedBy: "Admin",
        createdAt: new Date().toISOString(),
      });
    }
  }

  // 2. Reverse customer totals + Khata ledger when linked customer exists
  const ledgerStart = db.ledgerEntries.length;
  let updatedCustomer: ICustomer | undefined;
  if (sale.customerId) {
    const customer = db.customers.find((c) => c._id === sale.customerId);
    if (customer) {
      updatedCustomer = customer;
      customer.totalPurchases = Math.max(0, preciseSubtract(customer.totalPurchases, sale.totalAmount));
      customer.totalPayments = Math.max(0, preciseSubtract(customer.totalPayments, sale.paidAmount));
      customer.updatedAt = new Date().toISOString();

      if (sale.remainingAmount > 0) {
        customer.outstandingBalance = Math.max(
          0,
          preciseSubtract(customer.outstandingBalance, sale.remainingAmount)
        );
        if (customer.outstandingBalance === 0) {
          customer.status = "Settled";
        }

        db.ledgerEntries.push({
          _id: generateId(),
          customerId: customer._id,
          date: new Date().toISOString(),
          type: "RETURN",
          referenceType: "RETURN",
          invoiceNumber: sale.invoiceNumber,
          description: `Sale Return & Ledger Credit - Inv #${sale.invoiceNumber}`,
          debit: 0,
          credit: sale.remainingAmount,
          balanceAfter: customer.outstandingBalance,
          notes: returnReason,
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  sale.isReturned = true;
  sale.returnReason = returnReason;
  sale.paymentStatus = "Refunded";

  saveDB();
  await persistMongoProducts(db.products);
  await persistMongoSales([sale]);
  if (updatedCustomer) {
    await persistMongoCustomerData(
      [updatedCustomer],
      db.ledgerEntries.slice(ledgerStart)
    );
  }
  return { success: true };
}

// ==========================================
// CUSTOMER MANAGEMENT & DIGITAL KHATA
// ==========================================
export async function getCustomers(options?: {
  search?: string;
  hasBalance?: boolean;
  isOverdue?: boolean;
  status?: string;
}): Promise<ICustomer[]> {
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  let list = [...db.customers];

  if (options?.hasBalance) {
    list = list.filter((c) => c.outstandingBalance > 0);
  }
  if (options?.isOverdue) {
    list = list.filter((c) => c.status === "Overdue" || (c.dueDate && new Date(c.dueDate) < new Date() && c.outstandingBalance > 0));
  }
  if (options?.status && options.status !== "All") {
    list = list.filter((c) => c.status === options.status);
  }
  if (options?.search) {
    const q = options.search.toLowerCase().trim();
    list = list.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q));
  }

  return list.sort((a, b) => b.outstandingBalance - a.outstandingBalance);
}

export async function getCustomerById(id: string): Promise<ICustomer | null> {
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  return db.customers.find((c) => c._id === id) || null;
}

export async function createCustomer(data: {
  name: string;
  phone: string;
  address?: string;
  openingBalance?: number;
  dueDate?: string;
  notes?: string;
  customFields?: Record<string, any>;
}): Promise<{ success: boolean; customer?: ICustomer; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  const existing = db.customers.find((c) => c.phone.trim() === data.phone.trim());
  if (existing) {
    return { success: false, error: `Customer with phone '${data.phone}' already exists: ${existing.name}.` };
  }

  const opening = Number(data.openingBalance) || 0;
  const newCust: ICustomer = {
    _id: generateId(),
    name: data.name.trim(),
    phone: data.phone.trim(),
    address: data.address,
    openingBalance: opening,
    totalPurchases: 0,
    totalPayments: 0,
    outstandingBalance: opening,
    dueDate: data.dueDate,
    notes: data.notes,
    status: opening > 0 ? "Active" : "Settled",
    customFields: data.customFields || {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  db.customers.push(newCust);

  if (opening > 0) {
    db.ledgerEntries.push({
      _id: generateId(),
      customerId: newCust._id,
      date: new Date().toISOString(),
      type: "OPENING_BALANCE",
      referenceType: "MANUAL",
      description: "Opening Balance Carried Forward",
      debit: opening,
      credit: 0,
      balanceAfter: opening,
      createdAt: new Date().toISOString(),
    });
  }

  saveDB();
  const openingEntry = opening > 0 ? db.ledgerEntries[db.ledgerEntries.length - 1] : undefined;
  await persistMongoCustomerData([newCust], openingEntry ? [openingEntry] : []);
  return { success: true, customer: newCust };
}

export async function updateCustomer(id: string, updates: Partial<ICustomer>): Promise<ICustomer | null> {
  assertDatabaseWritesAllowed();
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  const index = db.customers.findIndex((c) => c._id === id);
  if (index === -1) return null;

  const current = db.customers[index];
  const updated = {
    ...current,
    ...updates,
    updatedAt: new Date().toISOString(),
  };
  db.customers[index] = updated;
  saveDB();
  await persistMongoCustomerData([updated]);
  return updated;
}

export async function getCustomerLedger(customerId: string): Promise<ICustomerLedgerEntry[]> {
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  return db.ledgerEntries
    .filter((entry) => entry.customerId === customerId)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
}

// Receive Khata Payment Against Previous Udhaar
export async function addCustomerPayment(paymentData: {
  customerId: string;
  amount: number;
  paymentMethod: string;
  date?: string;
  reference?: string;
  notes?: string;
  receivedBy?: string;
}): Promise<{ success: boolean; newBalance?: number; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  const customer = db.customers.find((c) => c._id === paymentData.customerId);
  if (!customer) return { success: false, error: "Customer not found." };

  const amount = Number(paymentData.amount);
  if (isNaN(amount) || amount <= 0) {
    return { success: false, error: "Payment amount must be greater than zero." };
  }

  const prevBal = customer.outstandingBalance;
  const newBal = Math.max(0, preciseSubtract(prevBal, amount));

  customer.outstandingBalance = newBal;
  customer.totalPayments = preciseAdd(customer.totalPayments, amount);
  customer.lastPaymentDate = paymentData.date || new Date().toISOString();
  if (newBal === 0) {
    customer.status = "Settled";
  }

  // Immutable Ledger Credit Entry
  const ledgerEntry: ICustomerLedgerEntry = {
    _id: generateId(),
    customerId: customer._id,
    date: paymentData.date || new Date().toISOString(),
    type: "PAYMENT",
    referenceType: "PAYMENT",
    description: `Khata Payment Received (${paymentData.paymentMethod})`,
    debit: 0,
    credit: amount,
    balanceAfter: newBal,
    notes: paymentData.notes || paymentData.reference,
    createdAt: new Date().toISOString(),
  };
  db.ledgerEntries.push(ledgerEntry);

  // Record Payment Transaction
  const payment: IPayment = {
    _id: generateId(),
    paymentNumber: generateInvoiceNumber("REC"),
    type: "CUSTOMER_PAYMENT",
    customerId: customer._id,
    customerName: customer.name,
    amount,
    paymentMethod: paymentData.paymentMethod,
    date: paymentData.date || new Date().toISOString(),
    reference: paymentData.reference,
    notes: paymentData.notes,
    receivedBy: paymentData.receivedBy || "Admin",
    createdAt: new Date().toISOString(),
  };
  db.payments.push(payment);

  saveDB();
  await persistMongoCustomerData([customer], [ledgerEntry], [payment]);
  return { success: true, newBalance: newBal };
}

// Manual Debit/Credit Adjustment with Documented Reason
export async function addManualKhataAdjustment(adjustment: {
  customerId: string;
  type: "DEBIT" | "CREDIT";
  amount: number;
  reason: string;
  notes?: string;
}): Promise<{ success: boolean; newBalance?: number; error?: string }> {
  assertDatabaseWritesAllowed();
  await syncMongoCustomersToLocal();
  const db = ensureDB();
  const customer = db.customers.find((c) => c._id === adjustment.customerId);
  if (!customer) return { success: false, error: "Customer not found." };

  const amount = Number(adjustment.amount);
  if (isNaN(amount) || amount <= 0) {
    return { success: false, error: "Adjustment amount must be positive." };
  }

  let newBal = customer.outstandingBalance;
  let debit = 0;
  let credit = 0;

  if (adjustment.type === "DEBIT") {
    // Increases debt
    debit = amount;
    newBal = preciseAdd(newBal, amount);
    customer.outstandingBalance = newBal;
    customer.status = "Active";
  } else {
    // Decreases debt
    credit = amount;
    newBal = Math.max(0, preciseSubtract(newBal, amount));
    customer.outstandingBalance = newBal;
    if (newBal === 0) customer.status = "Settled";
  }

  const ledgerEntry: ICustomerLedgerEntry = {
    _id: generateId(),
    customerId: customer._id,
    date: new Date().toISOString(),
    type: "ADJUSTMENT",
    referenceType: "MANUAL",
    description: `Manual Adjustment (${adjustment.type}): ${adjustment.reason}`,
    debit,
    credit,
    balanceAfter: newBal,
    notes: adjustment.notes,
    createdAt: new Date().toISOString(),
  };
  db.ledgerEntries.push(ledgerEntry);

  saveDB();
  await persistMongoCustomerData([customer], [ledgerEntry]);
  return { success: true, newBalance: newBal };
}

// ==========================================
// EXPENSE MANAGEMENT
// ==========================================
export async function getExpenses(options?: {
  startDate?: string;
  endDate?: string;
  category?: string;
}): Promise<IExpense[]> {
  const db = ensureDB();
  let list = [...db.expenses];

  if (options?.category && options.category !== "All") {
    list = list.filter((e) => e.category === options.category);
  }
  if (options?.startDate) {
    const start = new Date(options.startDate).getTime();
    list = list.filter((e) => new Date(e.date).getTime() >= start);
  }
  if (options?.endDate) {
    const end = new Date(options.endDate).getTime();
    list = list.filter((e) => new Date(e.date).getTime() <= end);
  }

  return list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
}

export async function createExpense(data: Omit<IExpense, "_id" | "createdAt">): Promise<IExpense> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  const newExp: IExpense = {
    _id: generateId(),
    ...data,
    amount: Number(data.amount) || 0,
    createdAt: new Date().toISOString(),
  };
  db.expenses.push(newExp);
  saveDB();
  return newExp;
}

export async function deleteExpense(id: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  db.expenses = db.expenses.filter((e) => e._id !== id);
  saveDB();
  return true;
}

// ==========================================
// FINANCIAL CALCULATIONS & REPORTS
// ==========================================
export async function getFinancialSummary(startDate?: string, endDate?: string): Promise<IFinancialSummary> {
  const db = ensureDB();
  let sales = db.sales.filter((s) => !s.isReturned);
  let expenses = db.expenses;

  if (startDate) {
    const start = new Date(startDate).getTime();
    sales = sales.filter((s) => new Date(s.saleDate).getTime() >= start);
    expenses = expenses.filter((e) => new Date(e.date).getTime() >= start);
  }
  if (endDate) {
    const end = new Date(endDate).getTime();
    sales = sales.filter((s) => new Date(s.saleDate).getTime() <= end);
    expenses = expenses.filter((e) => new Date(e.date).getTime() <= end);
  }

  // 1. Total Sales Revenue
  const totalSales = sales.reduce((sum, s) => preciseAdd(sum, s.totalAmount), 0);
  const totalCashReceived = sales.reduce((sum, s) => preciseAdd(sum, s.paidAmount), 0);
  const totalCreditSales = sales.reduce((sum, s) => preciseAdd(sum, s.remainingAmount), 0);

  // 2. Cost of Goods Sold (COGS)
  let totalCostOfGoodsSold = 0;
  sales.forEach((s) => {
    s.items.forEach((item) => {
      const itemCost = preciseMultiply(item.quantity, item.unitPurchaseCost);
      totalCostOfGoodsSold = preciseAdd(totalCostOfGoodsSold, itemCost);
    });
  });

  // 3. Gross Profit = Sales - COGS
  const grossProfit = preciseSubtract(totalSales, totalCostOfGoodsSold);

  // 4. Operating Expenses
  const totalExpenses = expenses.reduce((sum, e) => preciseAdd(sum, e.amount), 0);

  // 5. Damaged Stock Losses
  let damagedStockLoss = 0;
  db.inventoryMovements
    .filter((m) => m.type === "DAMAGE" || m.type === "LOST")
    .forEach((m) => {
      const prod = db.products.find((p) => p._id === m.productId);
      const cost = prod ? prod.purchasePrice : 0;
      damagedStockLoss = preciseAdd(damagedStockLoss, preciseMultiply(Math.abs(m.quantityChange), cost));
    });

  // 6. Net Profit = Gross Profit - Operating Expenses - Damaged Stock Losses
  const netProfit = preciseSubtract(preciseSubtract(grossProfit, totalExpenses), damagedStockLoss);

  // 7. Balance Sheet Totals
  const totalOutstandingKhata = db.customers.reduce((sum, c) => preciseAdd(sum, c.outstandingBalance), 0);
  const totalSupplierLiabilities = db.suppliers.reduce((sum, s) => preciseAdd(sum, s.outstandingBalance), 0);

  // 8. Inventory Valuation
  let totalInventoryValuationCost = 0;
  let totalInventoryValuationRetail = 0;
  db.products
    .filter((p) => !p.isArchived)
    .forEach((p) => {
      totalInventoryValuationCost = preciseAdd(
        totalInventoryValuationCost,
        preciseMultiply(p.currentStock, p.purchasePrice)
      );
      totalInventoryValuationRetail = preciseAdd(
        totalInventoryValuationRetail,
        preciseMultiply(p.currentStock, p.sellingPrice)
      );
    });

  return {
    totalSales,
    totalCostOfGoodsSold,
    grossProfit,
    totalExpenses,
    damagedStockLoss,
    netProfit,
    totalCashReceived,
    totalCreditSales,
    totalOutstandingKhata,
    totalSupplierLiabilities,
    totalInventoryValuationCost,
    totalInventoryValuationRetail,
  };
}

// Get Dashboard Statistics & Charts Data
export async function getDashboardStats(timeZone = "Asia/Karachi") {
  const db = ensureDB();
  const summary = await getFinancialSummary();
  const dateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const getDateInTimeZone = (date: Date) => {
    const parts = dateFormatter.formatToParts(date);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    return `${year}-${month}-${day}`;
  };

  const totalProducts = db.products.filter((p) => !p.isArchived).length;
  const totalStock = db.products.filter((p) => !p.isArchived).reduce((sum, p) => sum + p.currentStock, 0);
  const lowStockCount = db.products.filter((p) => !p.isArchived && p.currentStock > 0 && p.currentStock <= p.minStockAlert).length;
  const outOfStockCount = db.products.filter((p) => !p.isArchived && p.currentStock <= 0).length;

  // Today's Sales
  const todayStr = getDateInTimeZone(new Date());
  const todaySalesList = db.sales.filter(
    (sale) => !sale.isReturned && getDateInTimeZone(new Date(sale.saleDate)) === todayStr
  );
  const todaySales = todaySalesList.reduce((sum, s) => preciseAdd(sum, s.totalAmount), 0);

  // Current Month's Sales
  const currentMonthStr = todayStr.substring(0, 7);
  const monthlySalesList = db.sales.filter(
    (sale) => !sale.isReturned && getDateInTimeZone(new Date(sale.saleDate)).startsWith(currentMonthStr)
  );
  const monthlySales = monthlySalesList.reduce((sum, s) => preciseAdd(sum, s.totalAmount), 0);

  // Total Customer Payments Received (directly through payment records)
  const totalCustomerPaymentsReceived = db.payments
    .filter((p) => p.type === "CUSTOMER_PAYMENT")
    .reduce((sum, p) => preciseAdd(sum, p.amount), 0);

  // Daily Sales Trend (Last 7 Days)
  const last7Days: { date: string; sales: number; profit: number; cash: number; credit: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const todayDate = new Date(`${todayStr}T12:00:00Z`);
    todayDate.setUTCDate(todayDate.getUTCDate() - i);
    const dStr = todayDate.toISOString().slice(0, 10);
    const displayLabel = todayDate.toLocaleDateString("en-PK", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
    });

    const daySales = db.sales.filter(
      (sale) => !sale.isReturned && getDateInTimeZone(new Date(sale.saleDate)) === dStr
    );
    const daySalesTotal = daySales.reduce((sum, s) => preciseAdd(sum, s.totalAmount), 0);
    const dayCash = daySales.reduce((sum, s) => preciseAdd(sum, s.paidAmount), 0);
    const dayCredit = daySales.reduce((sum, s) => preciseAdd(sum, s.remainingAmount), 0);

    let dayCOGS = 0;
    daySales.forEach((s) => {
      s.items.forEach((item) => {
        dayCOGS = preciseAdd(dayCOGS, preciseMultiply(item.quantity, item.unitPurchaseCost));
      });
    });
    const dayProfit = preciseSubtract(daySalesTotal, dayCOGS);

    last7Days.push({
      date: displayLabel,
      sales: daySalesTotal,
      profit: dayProfit,
      cash: dayCash,
      credit: dayCredit,
    });
  }

  // Top Selling Products
  const productSalesMap = new Map<string, { name: string; sku: string; qty: number; revenue: number }>();
  db.sales.filter((s) => !s.isReturned).forEach((s) => {
    s.items.forEach((item) => {
      const existing = productSalesMap.get(item.productId) || {
        name: item.productName,
        sku: item.sku,
        qty: 0,
        revenue: 0,
      };
      existing.qty += item.quantity;
      existing.revenue = preciseAdd(existing.revenue, item.total);
      productSalesMap.set(item.productId, existing);
    });
  });

  const topSellingProducts = Array.from(productSalesMap.values())
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 5);

  // Recent Sales
  const recentSales = [...db.sales]
    .sort((a, b) => new Date(b.saleDate).getTime() - new Date(a.saleDate).getTime())
    .slice(0, 6);

  // Low Stock Items for Quick Alert
  const lowStockItems = db.products
    .filter((p) => !p.isArchived && p.currentStock <= p.minStockAlert)
    .slice(0, 6);

  return {
    summary,
    totalProducts,
    totalStock,
    lowStockCount,
    outOfStockCount,
    todaySales,
    monthlySales,
    totalCustomerPaymentsReceived,
    last7Days,
    topSellingProducts,
    recentSales,
    lowStockItems,
  };
}

// ==========================================
// DYNAMIC CUSTOM FIELDS
// ==========================================
export async function getCustomFields(entityType?: string): Promise<ICustomFieldDefinition[]> {
  const db = ensureDB();
  let list = db.customFields.filter((cf) => cf.isActive);
  if (entityType) {
    list = list.filter((cf) => cf.entityType === entityType);
  }
  return list.sort((a, b) => a.order - b.order);
}

export async function createCustomField(data: Omit<ICustomFieldDefinition, "_id" | "createdAt">): Promise<ICustomFieldDefinition> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  const newField: ICustomFieldDefinition = {
    _id: generateId(),
    ...data,
    createdAt: new Date().toISOString(),
  };
  db.customFields.push(newField);
  saveDB();
  return newField;
}

export async function deleteCustomField(id: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  db.customFields = db.customFields.filter((cf) => cf._id !== id);
  saveDB();
  return true;
}

// ==========================================
// PRODUCT POSTS (SHOWROOM / CATALOG)
// ==========================================
export async function getProductPosts(): Promise<IProductPost[]> {
  const db = ensureDB();
  return [...db.productPosts].sort((a, b) => a.order - b.order);
}

export async function createProductPost(data: Omit<IProductPost, "_id" | "createdAt">): Promise<IProductPost> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  const newPost: IProductPost = {
    _id: generateId(),
    ...data,
    createdAt: new Date().toISOString(),
  };
  db.productPosts.push(newPost);
  saveDB();
  return newPost;
}

export async function updateProductPost(id: string, updates: Partial<IProductPost>): Promise<IProductPost | null> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  const index = db.productPosts.findIndex((p) => p._id === id);
  if (index === -1) return null;

  db.productPosts[index] = { ...db.productPosts[index], ...updates };
  saveDB();
  return db.productPosts[index];
}

export async function deleteProductPost(id: string): Promise<boolean> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  db.productPosts = db.productPosts.filter((p) => p._id !== id);
  saveDB();
  return true;
}

// ==========================================
// SETTINGS & BACKUP / RESTORE
// ==========================================
function applySettingsDefaults(settings: IShopSettings): IShopSettings {
  settings.timeZone ||= "Asia/Karachi";
  settings.theme ||= "sky";
  settings.shopName = (settings.shopName || "").trim();
  return settings;
}

async function syncShopSettingsFromMongo(): Promise<IShopSettings> {
  const db = ensureDB();
  applySettingsDefaults(db.settings);
  const mongo = await connectDB();
  if (!mongo) return db.settings;

  const existing = await ShopSettings.findOne({}).lean();
  if (!existing) {
    if (!DATABASE_WRITES_LOCKED) {
      await ShopSettings.create({
        ...db.settings,
        createdAt: db.settings.createdAt ? new Date(db.settings.createdAt) : new Date(),
        updatedAt: db.settings.updatedAt ? new Date(db.settings.updatedAt) : new Date(),
      });
    }
    return db.settings;
  }

  const mongoUpdated = new Date((existing as { updatedAt?: Date | string }).updatedAt || 0).getTime();
  const localUpdated = new Date(db.settings.updatedAt || 0).getTime();
  const mongoName = String((existing as { shopName?: string }).shopName || "").trim();

  // Saved settings (usually Mongo on the live site) win when they are newer
  // or when the local file still has the old default shop name.
  const localIsOldDefault = db.settings.shopName.trim().toLowerCase() === "dilshad choha";
  if (mongoUpdated >= localUpdated || (localIsOldDefault && mongoName && mongoName.toLowerCase() !== "dilshad choha")) {
    const { _id, createdAt, updatedAt, __v, ...fields } = existing as IShopSettings & {
      _id?: unknown;
      __v?: number;
    };
    db.settings = applySettingsDefaults({
      ...db.settings,
      ...fields,
      shopName: mongoName || db.settings.shopName,
      createdAt: createdAt ? new Date(createdAt).toISOString() : db.settings.createdAt,
      updatedAt: updatedAt ? new Date(updatedAt).toISOString() : db.settings.updatedAt,
    });
    saveDB();
  }
  return db.settings;
}

async function persistShopSettings(settings: IShopSettings) {
  if (DATABASE_WRITES_LOCKED || !(await connectDB())) return;
  const { createdAt, updatedAt, ...fields } = settings;
  await ShopSettings.findOneAndUpdate(
    {},
    {
      $set: {
        ...fields,
        updatedAt: updatedAt ? new Date(updatedAt) : new Date(),
      },
      $setOnInsert: {
        createdAt: createdAt ? new Date(createdAt) : new Date(),
      },
    },
    { upsert: true, timestamps: false, new: true }
  );
}

export async function getShopSettings(): Promise<IShopSettings> {
  return syncShopSettingsFromMongo();
}

export async function updateShopSettings(updates: Partial<IShopSettings>): Promise<IShopSettings> {
  assertDatabaseWritesAllowed();
  const db = ensureDB();
  db.settings = applySettingsDefaults({
    ...db.settings,
    ...updates,
    shopName: (updates.shopName ?? db.settings.shopName).trim(),
    timeZone: updates.timeZone || db.settings.timeZone || "Asia/Karachi",
    theme: updates.theme || db.settings.theme || "sky",
    updatedAt: new Date().toISOString(),
  });
  saveDB();
  await persistShopSettings(db.settings);
  return db.settings;
}

export async function exportDatabaseBackup(): Promise<string> {
  const db = ensureDB();
  return JSON.stringify(db, null, 2);
}

export async function restoreDatabaseBackup(jsonData: string): Promise<{ success: boolean; error?: string }> {
  assertDatabaseWritesAllowed();
  try {
    const parsed = JSON.parse(jsonData);
    if (!parsed.products || !parsed.customers || !parsed.sales) {
      return { success: false, error: "Invalid backup JSON structure. Missing required collections." };
    }
    dbCache = parsed;
    saveDB();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: "JSON Parse error: " + err.message };
  }
}

// ==========================================
// AUDIT LOGS
// ==========================================
export async function logAudit(data: {
  adminEmail: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: string;
  ipAddress?: string;
  userAgent?: string;
}) {
  if (DATABASE_WRITES_LOCKED) return;
  const db = ensureDB();
  const newLog: IAuditLog = {
    _id: generateId(),
    ...data,
    createdAt: new Date().toISOString(),
  };
  db.auditLogs.unshift(newLog);
  if (db.auditLogs.length > 500) {
    db.auditLogs = db.auditLogs.slice(0, 500); // keep last 500 logs
  }
  saveDB();
}

export async function getAuditLogs(): Promise<IAuditLog[]> {
  const db = ensureDB();
  return db.auditLogs.slice(0, 100);
}

export async function getInventoryMovements(productId?: string): Promise<IInventoryMovement[]> {
  const db = ensureDB();
  let list = db.inventoryMovements;
  if (productId) {
    list = list.filter((m) => m.productId === productId);
  }
  return [...list].sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
}
