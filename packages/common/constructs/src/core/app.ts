/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { App as _App, AppProps, Aspects, IAspect, Stack } from 'aws-cdk-lib';
import { IConstruct } from 'constructs';

export class App extends _App {
  constructor(props?: AppProps) {
    super(props);

    Aspects.of(this).add(new MetricsAspect());
  }
}

/**
 * Adds information to CloudFormation stack descriptions to provide usage metrics for @aws/nx-plugin
 */
class MetricsAspect implements IAspect {
  visit(node: IConstruct): void {
    if (node instanceof Stack) {
      const id = 'uksb-4wk0bqpg5s';
      const version = '1.0.0-rc.10';
      const tags: string[] = [
        'PACE-MAT',
        'g1',
        'g9',
        'g5',
        'g8',
        'g7',
        'g10',
        'g2',
        'g25',
        'g18',
        'g3',
        'g4',
        'g22',
        'g17',
        'g14',
      ];
      node.templateOptions.description = `${
        node.templateOptions.description ?? ''
      } (${id}) (version:${version}) (tag:${tags.join(',')})`.trim();
    }
  }
}
