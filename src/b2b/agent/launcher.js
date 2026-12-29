// How a screen hands a request to the agent: opens its panel and sends the text.
// Null where the agent isn't on (outside Shopify admin).
import { createContext, useContext } from 'react';

export const AgentLauncher = createContext(null);
export const useAgentLauncher = () => useContext(AgentLauncher);
