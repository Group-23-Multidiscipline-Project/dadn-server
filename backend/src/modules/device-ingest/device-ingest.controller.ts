import { Controller, Get, LOG_LEVELS, Query } from '@nestjs/common';
import { IrrigationStatusQueryDto } from './dto/irrigation-status-query.dto';
import { SensorHistoryQueryDto } from './dto/sensor-history-query.dto';
import { SystemLogQueryDto } from './dto/system-log-query.dto';
import { DeviceIngestService } from './device-ingest.service';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';

@ApiTags('device-ingest')
@Controller('device')
export class DeviceIngestController {
  constructor(private readonly deviceIngestService: DeviceIngestService) {}

  @Get('sensors/history')
  @ApiOperation({ summary: 'Get sensor history' })
  @ApiQuery({ name: 'nodeId', required: false, type: String })
  @ApiQuery({ name: 'sensor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 10 })
  getSensorHistory(@Query() query: SensorHistoryQueryDto) {
    return this.deviceIngestService.getSensorHistory(query);
  }

  @Get('irrigation/status')
  @ApiOperation({ summary: 'Get irrigation status' })
  @ApiQuery({ name: 'nodeId', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 10 })
  getIrrigationStatus(@Query() query: IrrigationStatusQueryDto) {
    return this.deviceIngestService.getIrrigationStatus(query);
  }

  @Get('system/logs')
  @ApiOperation({ summary: 'Get system logs' })
  @ApiQuery({
    name: 'level',
    required: false,
    enum: LOG_LEVELS,
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 10 })
  getSystemLogs(@Query() query: SystemLogQueryDto) {
    return this.deviceIngestService.getSystemLogs(query);
  }
}
