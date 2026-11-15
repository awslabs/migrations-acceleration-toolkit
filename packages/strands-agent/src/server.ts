/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { strandsSessionManager } from './agent.js';
import { CHAT_MODEL } from './config.js';
import { createAppRouter } from './router.js';
import { startChatAgentServer } from './trpc-server.js';

console.log(
  `Strands Agent: model=${CHAT_MODEL} provider=bedrock region=${process.env.AWS_REGION ?? '(unset)'}`,
);

startChatAgentServer(createAppRouter(strandsSessionManager), 'Strands Agent');
