/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { PiletApi } from 'piral';
import Add from './add';
import Wait from './wait';
import Approve from './approve';

export const setup = (app: PiletApi) => {
  app.registerExtension('mat-core:add', Add);
  app.registerExtension('mat-core:wait', Wait);
  app.registerExtension('mat-core:approve', Approve);

  console.log('mat-core pilet: registered extensions!');
};
