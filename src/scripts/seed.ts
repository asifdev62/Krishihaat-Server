import { randomBytes, scrypt } from "node:crypto";
import dotenv from "dotenv";
import mongoose, { Types } from "mongoose";
import { connectDatabase, disconnectDatabase } from "../config/database.js";
import { BatchModel, type BatchStatus } from "../modules/batch/batch.model.js";
import { CropModel, type CropCategory } from "../modules/crop/crop.model.js";
import { OrderModel } from "../modules/order/order.model.js";
import { PaymentModel } from "../modules/payment/payment.model.js";
import {
  UserModel,
  type UserRole,
} from "../modules/user/user.model.js";

dotenv.config({ quiet: true });

// ---------------------------------------------------------------------------
// Demo credentials (override with SEED_* environment variables when needed)
// ---------------------------------------------------------------------------
const DEFAULT_ADMIN_PASSWORD = "Admin@1234";
const DEFAULT_OPERATOR_PASSWORD = "Operator@1234";
const DEFAULT_BUYER_PASSWORD = "Buyer@1234";

function envValue(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : fallback;
}

// ---------------------------------------------------------------------------
// Better Auth compatible scrypt password hashing
// (matches @better-auth/utils/password used by the Next.js frontend)
// ---------------------------------------------------------------------------
const SCRYPT_N = 16384;
const SCRYPT_R = 16;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;

function derivePasswordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT_KEY_LENGTH,
      {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        maxmem: 128 * SCRYPT_N * SCRYPT_R * 2,
      },
      (error, key) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(key);
      }
    );
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await derivePasswordKey(password, salt);
  return `${salt}:${key.toString("hex")}`;
}

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------
function now(): Date {
  return new Date();
}

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

// ---------------------------------------------------------------------------
// Seed definitions
// ---------------------------------------------------------------------------
type SeedUser = {
  key: string;
  name: string;
  email: string;
  password: string;
  role: UserRole;
  isVerified: boolean;
  phone: string;
  district: string;
  address: string;
  farmName: string;
  image: string | null;
};

const seedUsers: SeedUser[] = [
  {
    key: "admin",
    name: "KrishiHaat Admin",
    email: envValue("SEED_ADMIN_EMAIL", "admin@krishihaat.com").toLowerCase(),
    password: envValue("SEED_ADMIN_PASSWORD", DEFAULT_ADMIN_PASSWORD),
    role: "admin",
    isVerified: true,
    phone: "01712345000",
    district: "Dhaka",
    address: "House 18, Road 11, Gulshan 2, Dhaka",
    farmName: "",
    image: null,
  },
  {
    key: "operator1",
    name: "Rafiqul Islam",
    email: envValue("SEED_OPERATOR_EMAIL", "operator@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345001",
    district: "Rajshahi",
    address: "Bagha Bazar, Rajshahi",
    farmName: "Rajshahi Mango Growers Cooperative",
    image: null,
  },
  {
    key: "operator2",
    name: "Farzana Akter",
    email: envValue("SEED_OPERATOR2_EMAIL", "operator2@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR2_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345002",
    district: "Sylhet",
    address: "Jaflong Road, Sylhet",
    farmName: "Sylhet Hills Farmer Group",
    image: null,
  },
  {
    key: "operator3",
    name: "Kamal Hossain",
    email: envValue("SEED_OPERATOR3_EMAIL", "operator3@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR3_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345003",
    district: "Barishal",
    address: "Nathullabad, Barishal",
    farmName: "Barishal River Fresh Cooperative",
    image: null,
  },
  {
    key: "operator4",
    name: "Shahidul Haque",
    email: envValue("SEED_OPERATOR4_EMAIL", "operator4@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR4_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: true,
    phone: "01712345004",
    district: "Bogura",
    address: "Sherpur Upazila, Bogura",
    farmName: "Bogura Agro Farmers Group",
    image: null,
  },
  {
    key: "operatorPending",
    name: "Nasir Uddin",
    email: envValue("SEED_OPERATOR5_EMAIL", "operator5@krishihaat.com").toLowerCase(),
    password: envValue("SEED_OPERATOR5_PASSWORD", DEFAULT_OPERATOR_PASSWORD),
    role: "operator",
    isVerified: false,
    phone: "01712345005",
    district: "Khulna",
    address: "Sonadanga, Khulna",
    farmName: "Khulna Fresh Growers",
    image: null,
  },
  {
    key: "buyer1",
    name: "Ayesha Rahman",
    email: envValue("SEED_USER_EMAIL", "buyer@krishihaat.com").toLowerCase(),
    password: envValue("SEED_USER_PASSWORD", DEFAULT_BUYER_PASSWORD),
    role: "user",
    isVerified: false,
    phone: "01812345001",
    district: "Dhaka",
    address: "House 12, Road 5, Dhanmondi, Dhaka",
    farmName: "",
    image: null,
  },
  {
    key: "buyer2",
    name: "Tanvir Hasan",
    email: envValue("SEED_USER2_EMAIL", "buyer2@krishihaat.com").toLowerCase(),
    password: envValue("SEED_USER2_PASSWORD", DEFAULT_BUYER_PASSWORD),
    role: "user",
    isVerified: false,
    phone: "01812345002",
    district: "Chattogram",
    address: "Flat 4B, Agrabad, Chattogram",
    farmName: "",
    image: null,
  },
];

type SeedCrop = {
  name: string;
  category: CropCategory;
  season: string;
  description: string;
  image: string;
};

const unsplash = (id: string): string =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1200&q=80`;

const seedCrops: SeedCrop[] = [
  {
    name: "Himsagar Mango",
    category: "Fruit",
    season: "Summer (May–June)",
    description:
      "Rajshahi's prized fibreless Himsagar mangoes, hand-picked at peak ripeness from mature orchard trees.",
    image: unsplash("1732472581875-89ff83f18439"),
  },
  {
    name: "Langra Mango",
    category: "Fruit",
    season: "Summer (June–July)",
    description:
      "Fragrant, juicy Langra mangoes with a rich sweet-tangy flavour, grown in Chapainawabganj orchards.",
    image: unsplash("1553279768-865429fa0078"),
  },
  {
    name: "Bombai Litchi",
    category: "Fruit",
    season: "Late spring (May–June)",
    description:
      "Plump, rose-scented litchis harvested fresh each morning and packed the same day for city buyers.",
    image: unsplash("1674041533747-17ad0049acd1"),
  },
  {
    name: "Kataribhog Aromatic Rice",
    category: "Rice & Grain",
    season: "Year-round harvest",
    description:
      "Slender-grain aromatic rice grown by smallholder families, milled fresh and supplied in sealed sacks.",
    image: unsplash("1586201375761-83865001e31c"),
  },
  {
    name: "Wild Forest Honey",
    category: "Honey & Dairy",
    season: "Spring collection",
    description:
      "Raw, unfiltered wild honey collected sustainably by hill and mangrove farming families.",
    image: unsplash("1587049352851-8d4e89133924"),
  },
  {
    name: "Padma Hilsa",
    category: "Fish",
    season: "Monsoon (June–September)",
    description:
      "Silver hilsa caught fresh from the Padma–Meghna river system and iced immediately for delivery.",
    image: unsplash("1522069169874-c58ec4b76be5"),
  },
  {
    name: "Bogura Potatoes",
    category: "Vegetable",
    season: "Winter (December–February)",
    description:
      "Firm, floury potatoes freshly dug from Bogura's sandy-loam soil and graded by size.",
    image: unsplash("1518977676601-b53f82aba655"),
  },
  {
    name: "Sylhet Green Chilli",
    category: "Spice",
    season: "Winter & spring",
    description:
      "Bright, medium-hot green chillies picked daily from Sylhet valley farms.",
    image: unsplash("1583119022894-919a68a3d0e3"),
  },
  {
    name: "Fresh Brinjal",
    category: "Vegetable",
    season: "Year-round harvest",
    description:
      "Glossy, tender brinjals grown with minimal pesticide by cooperative farms in Barishal.",
    image: unsplash("1615484477201-9f4953340fab"),
  },
];

type SeedOrderStatus = "confirmed" | "dispatched" | "delivered";

type SeedBatchOrder = {
  buyerKey: string;
  quantityKg: number;
  status: SeedOrderStatus;
};

type SeedBatch = {
  cropName: string;
  operatorKey: string;
  title: string;
  description: string;
  district: string;
  harvestInDays: number;
  totalKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  status: BatchStatus;
  soldOut?: boolean;
  createdDaysAgo: number;
  orders: SeedBatchOrder[];
};

const seedBatches: SeedBatch[] = [
  {
    cropName: "Himsagar Mango",
    operatorKey: "operator1",
    title: "Rajshahi Himsagar Mango — 1,200 kg",
    description:
      "This week's freshest shipment of Rajshahi Himsagar mangoes. Harvested at dawn, sorted by hand, and packed in ventilated crates for city delivery.",
    district: "Rajshahi",
    harvestInDays: 14,
    totalKg: 1200,
    pricePerKg: 120,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 0.4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 40, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 60, status: "confirmed" },
    ],
  },
  {
    cropName: "Langra Mango",
    operatorKey: "operator1",
    title: "Chapainawabganj Langra Mango — 900 kg",
    description:
      "Aromatic, juicy Langra mangoes from mature trees in Chapainawabganj. Pre-order now and receive them freshly picked on harvest day.",
    district: "Chapainawabganj",
    harvestInDays: 21,
    totalKg: 900,
    pricePerKg: 110,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "open",
    createdDaysAgo: 1,
    orders: [
      { buyerKey: "buyer1", quantityKg: 30, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 60, status: "confirmed" },
    ],
  },
  {
    cropName: "Bombai Litchi",
    operatorKey: "operator1",
    title: "Rajshahi Bombai Litchi — 600 kg",
    description:
      "Sweet, plump Bombai litchis packed in bunches with leaves to lock in freshness. Limited seasonal harvest from Rajshahi orchards.",
    district: "Rajshahi",
    harvestInDays: 9,
    totalKg: 600,
    pricePerKg: 220,
    minOrderKg: 5,
    deliveryCharge: 130,
    status: "open",
    createdDaysAgo: 1.6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 15, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 25, status: "confirmed" },
    ],
  },
  {
    cropName: "Wild Forest Honey",
    operatorKey: "operator2",
    title: "Sylhet Wild Forest Honey — 180 kg",
    description:
      "Raw wild honey harvested sustainably by Sylhet hill families. Unheated and unfiltered, with a deep floral aroma and natural crystallization.",
    district: "Sylhet",
    harvestInDays: 25,
    totalKg: 180,
    pricePerKg: 650,
    minOrderKg: 1,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 4,
    orders: [
      { buyerKey: "buyer1", quantityKg: 4, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 6, status: "confirmed" },
    ],
  },
  {
    cropName: "Padma Hilsa",
    operatorKey: "operator3",
    title: "Padma Hilsa Catch — 350 kg",
    description:
      "Fresh Padma hilsa from Barishal's river ghats, iced within minutes of landing and delivered in insulated boxes.",
    district: "Barishal",
    harvestInDays: 11,
    totalKg: 350,
    pricePerKg: 950,
    minOrderKg: 2,
    deliveryCharge: 150,
    status: "open",
    createdDaysAgo: 3,
    orders: [
      { buyerKey: "buyer1", quantityKg: 5, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 10, status: "confirmed" },
    ],
  },
  {
    cropName: "Fresh Brinjal",
    operatorKey: "operator3",
    title: "Barishal Fresh Brinjal — 800 kg",
    description:
      "Glossy, tender brinjals picked at the right size by Barishal cooperative farmers. Ideal for households and restaurants.",
    district: "Barishal",
    harvestInDays: 16,
    totalKg: 800,
    pricePerKg: 55,
    minOrderKg: 10,
    deliveryCharge: 100,
    status: "open",
    createdDaysAgo: 6,
    orders: [
      { buyerKey: "buyer1", quantityKg: 20, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 30, status: "confirmed" },
    ],
  },
  {
    cropName: "Bogura Potatoes",
    operatorKey: "operator4",
    title: "Bogura Potatoes — 2,500 kg",
    description:
      "Freshly lifted, firm Bogura potatoes graded by size and stored in ventilated crates. Perfect for families, canteens and small retailers.",
    district: "Bogura",
    harvestInDays: 30,
    totalKg: 2500,
    pricePerKg: 32,
    minOrderKg: 50,
    deliveryCharge: 180,
    status: "open",
    createdDaysAgo: 5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 100, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 150, status: "confirmed" },
    ],
  },
  {
    cropName: "Sylhet Green Chilli",
    operatorKey: "operator2",
    title: "Sylhet Green Chilli — 300 kg",
    description:
      "Bright, medium-hot green chillies picked every morning from Sylhet valley farms and packed in breathable baskets.",
    district: "Sylhet",
    harvestInDays: 7,
    totalKg: 300,
    pricePerKg: 90,
    minOrderKg: 5,
    deliveryCharge: 110,
    status: "open",
    createdDaysAgo: 0.25,
    orders: [
      { buyerKey: "buyer1", quantityKg: 10, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 15, status: "confirmed" },
    ],
  },
  {
    cropName: "Kataribhog Aromatic Rice",
    operatorKey: "operator2",
    title: "Sylhet Kataribhog Rice — 1,000 kg",
    description:
      "This small-batch Kataribhog harvest sold out quickly. Join the next harvest waitlist by browsing other open batches.",
    district: "Sylhet",
    harvestInDays: 20,
    totalKg: 1000,
    pricePerKg: 95,
    minOrderKg: 25,
    deliveryCharge: 160,
    status: "open",
    soldOut: true,
    createdDaysAgo: 2.5,
    orders: [
      { buyerKey: "buyer1", quantityKg: 400, status: "confirmed" },
      { buyerKey: "buyer2", quantityKg: 600, status: "confirmed" },
    ],
  },
  {
    cropName: "Himsagar Mango",
    operatorKey: "operator1",
    title: "Rajshahi Himsagar Mango — Early Dispatch (600 kg)",
    description:
      "An early-season Himsagar batch that has already been harvested and handed to the courier for city delivery.",
    district: "Rajshahi",
    harvestInDays: -1,
    totalKg: 600,
    pricePerKg: 120,
    minOrderKg: 10,
    deliveryCharge: 120,
    status: "dispatched",
    createdDaysAgo: 20,
    orders: [
      { buyerKey: "buyer1", quantityKg: 100, status: "dispatched" },
      { buyerKey: "buyer2", quantityKg: 150, status: "dispatched" },
    ],
  },
  {
    cropName: "Bogura Potatoes",
    operatorKey: "operator4",
    title: "Bogura Potatoes — Winter Delivery (800 kg)",
    description:
      "A completed winter potato harvest that was delivered to buyers across Dhaka and Chattogram.",
    district: "Bogura",
    harvestInDays: -12,
    totalKg: 800,
    pricePerKg: 30,
    minOrderKg: 50,
    deliveryCharge: 180,
    status: "delivered",
    createdDaysAgo: 35,
    orders: [
      { buyerKey: "buyer1", quantityKg: 300, status: "delivered" },
      { buyerKey: "buyer2", quantityKg: 500, status: "delivered" },
    ],
  },
  {
    cropName: "Bombai Litchi",
    operatorKey: "operator2",
    title: "Sylhet Bombai Litchi — Cancelled Harvest (450 kg)",
    description:
      "This harvest was cancelled after unseasonal rain affected the orchard. No orders were processed for this batch.",
    district: "Sylhet",
    harvestInDays: 6,
    totalKg: 450,
    pricePerKg: 200,
    minOrderKg: 5,
    deliveryCharge: 130,
    status: "cancelled",
    createdDaysAgo: 7,
    orders: [],
  },
];

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------
type SeededUser = {
  _id: Types.ObjectId;
  name: string;
  email: string;
  phone: string;
  district: string;
  address: string;
  farmName: string;
};

type SeededCrop = {
  _id: Types.ObjectId;
  name: string;
  category: CropCategory;
  image: string;
};

async function seedUsersAndAccounts(): Promise<
  Map<string, SeededUser>
> {
  const database = mongoose.connection.db;

  if (!database) {
    throw new Error("MongoDB connection is not ready.");
  }

  const accounts = database.collection("account");
  const usersByKey = new Map<string, SeededUser>();
  const timestamp = now();

  for (const seedUser of seedUsers) {
    const user = await UserModel.findOneAndUpdate(
      { email: seedUser.email },
      {
        $set: {
          name: seedUser.name,
          email: seedUser.email,
          emailVerified: true,
          image: seedUser.image,
          role: seedUser.role,
          isVerified: seedUser.isVerified,
          phone: seedUser.phone,
          district: seedUser.district,
          address: seedUser.address,
          farmName: seedUser.farmName,
          updatedAt: timestamp,
        },
        $setOnInsert: {
          createdAt: timestamp,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean<SeededUser | null>();

    if (!user) {
      throw new Error(`Unable to seed user ${seedUser.email}.`);
    }

    const userIdHex = user._id.toHexString();
    const passwordHash = await hashPassword(seedUser.password);

    await accounts.updateOne(
      { userId: user._id, providerId: "credential" },
      {
        $set: {
          accountId: userIdHex,
          userId: user._id,
          providerId: "credential",
          password: passwordHash,
          updatedAt: timestamp,
        },
        $setOnInsert: {
          createdAt: timestamp,
        },
      },
      { upsert: true }
    );

    usersByKey.set(seedUser.key, user);
  }

  return usersByKey;
}

async function removeLegacyCropIndexes(): Promise<void> {
  const database = mongoose.connection.db;

  if (!database) {
    throw new Error("MongoDB connection is not ready.");
  }

  const cropsCollection = database.collection("crops");
  const indexes = await cropsCollection.indexes();
  const legacyIndexes = indexes.filter((index) => {
    const keys = Object.keys(index.key ?? {});
    return (
      index.name === "slug_1" ||
      index.name === "originDistricts_1" ||
      index.name === "seasons_1" ||
      keys.some((key) =>
        ["slug", "originDistricts", "seasons"].includes(key)
      )
    );
  });

  for (const index of legacyIndexes) {
    if (index.name) {
      await cropsCollection.dropIndex(index.name);
      console.log(`Removed obsolete crop index: ${index.name}`);
    }
  }
}

async function upsertCrops(): Promise<Map<string, SeededCrop>> {
  await removeLegacyCropIndexes();

  const cropsByName = new Map<string, SeededCrop>();
  const timestamp = now();

  for (const seedCrop of seedCrops) {
    const crop = await CropModel.findOneAndUpdate(
      { name: seedCrop.name },
      {
        $set: {
          name: seedCrop.name,
          category: seedCrop.category,
          season: seedCrop.season,
          description: seedCrop.description,
          image: seedCrop.image,
          isActive: true,
        },
        $setOnInsert: {
          createdAt: timestamp,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean<SeededCrop | null>();

    if (!crop) {
      throw new Error(`Unable to seed crop ${seedCrop.name}.`);
    }

    cropsByName.set(seedCrop.name, crop);
  }

  return cropsByName;
}

async function seedBatchesAndOrders(
  usersByKey: Map<string, SeededUser>,
  cropsByName: Map<string, SeededCrop>
): Promise<void> {
  let orderSequence = 1;

  for (const seedBatch of seedBatches) {
    const crop = cropsByName.get(seedBatch.cropName);
    const operator = usersByKey.get(seedBatch.operatorKey);

    if (!crop) {
      throw new Error(`Missing seeded crop: ${seedBatch.cropName}`);
    }

    if (!operator) {
      throw new Error(`Missing seeded operator: ${seedBatch.operatorKey}`);
    }

    const soldKg = seedBatch.orders.reduce(
      (total, order) => total + order.quantityKg,
      0
    );
    const availableKg =
      seedBatch.status === "cancelled" || seedBatch.soldOut
        ? 0
        : Math.max(seedBatch.totalKg - soldKg, 0);

    if (soldKg > seedBatch.totalKg) {
      throw new Error(`Orders exceed total kg for batch: ${seedBatch.title}`);
    }

    const createdDate = daysAgo(seedBatch.createdDaysAgo);
    const harvestDate = daysFromNow(seedBatch.harvestInDays);

    const batch = await BatchModel.findOneAndUpdate(
      { title: seedBatch.title, operatorEmail: operator.email },
      {
        $set: {
          cropId: crop._id,
          cropName: crop.name,
          category: crop.category,
          title: seedBatch.title,
          description: seedBatch.description,
          image: crop.image,
          district: seedBatch.district,
          harvestDate,
          totalKg: seedBatch.totalKg,
          availableKg,
          pricePerKg: seedBatch.pricePerKg,
          minOrderKg: seedBatch.minOrderKg,
          deliveryCharge: seedBatch.deliveryCharge,
          status: seedBatch.status,
          operatorName: operator.name,
          operatorEmail: operator.email,
          farmName: operator.farmName,
          createdAt: createdDate,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean<{
      _id: Types.ObjectId;
      cropName: string;
      image: string;
      harvestDate: Date;
      operatorEmail: string;
      farmName: string;
      title: string;
    } | null>();

    if (!batch) {
      throw new Error(`Unable to seed batch: ${seedBatch.title}`);
    }

    for (const [orderIndex, seedOrder] of seedBatch.orders.entries()) {
      const buyer = usersByKey.get(seedOrder.buyerKey);

      if (!buyer) {
        throw new Error(`Missing seeded buyer: ${seedOrder.buyerKey}`);
      }

      const sequence = orderSequence.toString().padStart(3, "0");
      orderSequence += 1;
      const tranId = `SEEDPAY${sequence}`;
      const valId = `SEEDVAL${sequence}`;
      const orderCreatedAt = addHours(createdDate, 2 + orderIndex);
      const paymentCreatedAt = addHours(orderCreatedAt, 0.1);
      const totalAmount =
        seedOrder.quantityKg * seedBatch.pricePerKg +
        seedBatch.deliveryCharge;

      const order = await OrderModel.findOneAndUpdate(
        { tranId },
        {
          $setOnInsert: {
            batchId: batch._id,
            batchTitle: batch.title,
            cropName: batch.cropName,
            image: batch.image,
            harvestDate: batch.harvestDate,
            operatorEmail: batch.operatorEmail,
            farmName: batch.farmName,
            buyerName: buyer.name,
            buyerEmail: buyer.email,
            buyerPhone: buyer.phone,
            deliveryAddress: buyer.address,
            deliveryDistrict: buyer.district,
            quantityKg: seedOrder.quantityKg,
            pricePerKg: seedBatch.pricePerKg,
            deliveryCharge: seedBatch.deliveryCharge,
            totalAmount,
            status: seedOrder.status,
            paymentStatus: "paid",
            tranId,
            createdAt: orderCreatedAt,
          },
        },
        { upsert: true, returnDocument: "after" }
      ).lean<{ _id: Types.ObjectId } | null>();

      if (!order) {
        throw new Error(`Unable to seed order ${tranId}.`);
      }

      await PaymentModel.updateOne(
        { tranId },
        {
          $setOnInsert: {
            orderId: order._id,
            batchId: batch._id,
            tranId,
            valId,
            amount: totalAmount,
            currency: "BDT",
            status: "VALID",
            cardType: orderIndex % 2 === 0 ? "VISA-SSL" : "MASTER-SSL",
            buyerEmail: buyer.email,
            operatorEmail: batch.operatorEmail,
            cropName: batch.cropName,
            createdAt: paymentCreatedAt,
          },
        },
        { upsert: true }
      );
    }
  }
}

async function main(): Promise<void> {
  await connectDatabase();

  try {
    const usersByKey = await seedUsersAndAccounts();
    const cropsByName = await upsertCrops();
    await seedBatchesAndOrders(usersByKey, cropsByName);

    const [userCount, cropCount, batchCount, orderCount, paymentCount] =
      await Promise.all([
        UserModel.countDocuments(),
        CropModel.countDocuments(),
        BatchModel.countDocuments(),
        OrderModel.countDocuments(),
        PaymentModel.countDocuments(),
      ]);

    console.log("KrishiHaat seed completed successfully.");
    console.log(
      `Totals in database: ${userCount} users, ${cropCount} crops, ${batchCount} batches, ${orderCount} orders, ${paymentCount} payments.`
    );
    console.log("Demo accounts:");
    for (const seedUser of seedUsers) {
      const label =
        seedUser.role === "admin"
          ? "Admin"
          : seedUser.role === "operator"
            ? seedUser.isVerified
              ? "Operator (verified)"
              : "Operator (pending verification)"
            : "Buyer";
      console.log(`  - ${label}: ${seedUser.email}`);
    }
    console.log(
      "Passwords are documented in README.md (override with SEED_* env vars)."
    );
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error("KrishiHaat seed failed.");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
