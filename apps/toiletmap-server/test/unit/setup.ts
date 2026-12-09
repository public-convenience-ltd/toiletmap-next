import { blockNetwork } from "../network-guard";

// Unit tests reach nothing over the network.
blockNetwork();
