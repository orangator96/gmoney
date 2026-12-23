// What the screens call a store (the server's `retailer`).
import { showDate } from "../dates.ts";

export const storeName = (retailer?: string) => (retailer === "costco" ? "Costco" : retailer === "sams_club" ? "Sam's Club" : "Amazon");

/** What stands for an order where its number is shown: a receipt has none worth showing, so its date does. */
export const orderLabel = (o: { orderRef: string; receipt: boolean; date: string }) => (o.receipt ? `Receipt ${showDate(o.date)}` : o.orderRef);
