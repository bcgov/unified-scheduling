using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Unified.Authorization.Seeders;
using Unified.Common.Seeding;
using Unified.Db;
using Unified.Db.Models;
using Unified.Tests.TestHelpers;
using Unified.UserManagement;
using Unified.UserManagement.Seeders;

namespace Unified.Tests.UserManagement.Seeders;

public sealed class SeedDataValidationTests
{
    [Fact]
    public async Task RegionSeeder_ExistingRegion_PreservesJustinIdWhileUpdatingSeedControlledFields()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        var options = new DbContextOptionsBuilder<UnifiedDbContext>().UseSqlite(connection).Options;
        await using var dbContext = new SqliteTestUnifiedDbContext(options);
        await dbContext.Database.EnsureCreatedAsync(TestContext.Current.CancellationToken);
        dbContext.Regions.Add(
            new Region
            {
                Id = 100,
                JustinId = 42,
                Name = "Old",
            }
        );
        await dbContext.SaveChangesAsync(TestContext.Current.CancellationToken);

        var seeder = new RegionSeeder(
            new NullLogger<RegionSeeder>(),
            [new RegionSeedConfiguration { Source = "test", Definitions = [new() { Id = 100, Name = "New" }] }]
        );
        await seeder.SeedAsync(dbContext, TestContext.Current.CancellationToken);

        var region = await dbContext.Regions.SingleAsync(TestContext.Current.CancellationToken);
        Assert.Equal(42, region.JustinId);
        Assert.Equal("New", region.Name);
    }

    [Fact]
    public async Task SheriffRegionLocationData_CanSeedCleanDatabase()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        var options = new DbContextOptionsBuilder<UnifiedDbContext>().UseSqlite(connection).Options;
        await using var dbContext = new SqliteTestUnifiedDbContext(options);
        await dbContext.Database.EnsureCreatedAsync(TestContext.Current.CancellationToken);

        await new RegionSeeder(
            new NullLogger<RegionSeeder>(),
            [
                new RegionSeedConfiguration
                {
                    Source = UserManagementSeedDataSets.SheriffRegionLocationDataSet,
                    Definitions = SheriffRegionSeedData.Instance.Definitions,
                },
            ]
        ).SeedAsync(dbContext, TestContext.Current.CancellationToken);
        await new LocationSeeder(
            new NullLogger<LocationSeeder>(),
            [
                new LocationSeedConfiguration
                {
                    Source = UserManagementSeedDataSets.SheriffRegionLocationDataSet,
                    Definitions = SheriffLocationSeedData.Instance.Definitions,
                },
            ]
        ).SeedAsync(dbContext, TestContext.Current.CancellationToken);

        Assert.Equal(
            SheriffRegionSeedData.Instance.Definitions.Count,
            await dbContext.Regions.CountAsync(TestContext.Current.CancellationToken)
        );
        Assert.Equal(
            SheriffLocationSeedData.Instance.Definitions.Count,
            await dbContext.Locations.CountAsync(TestContext.Current.CancellationToken)
        );
        var provincialOperationsCentre = await dbContext.Locations.SingleAsync(
            location => location.AgencyId == "SS2",
            TestContext.Current.CancellationToken
        );
        Assert.Equal("2039", provincialOperationsCentre.JustinLocationCode);
    }

    [Fact]
    public async Task LocationSeeder_ExistingLocation_DoesNotOverwriteAttributesAndAddsMissing()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync(cancellationToken);
        var options = new DbContextOptionsBuilder<UnifiedDbContext>().UseSqlite(connection).Options;
        await using var dbContext = new SqliteTestUnifiedDbContext(options);
        await dbContext.Database.EnsureCreatedAsync(cancellationToken);
        dbContext.Regions.Add(new Region { Id = 4, Name = "Vancouver" });
        dbContext.Locations.Add(
            new Location
            {
                Id = 2,
                AgencyId = "SS2",
                Name = "Operationally renamed",
                JustinLocationCode = "9999",
                RegionId = 4,
                Timezone = "America/Edmonton",
            }
        );
        await dbContext.SaveChangesAsync(cancellationToken);

        await new LocationSeeder(
            NullLogger<LocationSeeder>.Instance,
            [
                new LocationSeedConfiguration
                {
                    Source = "test",
                    Definitions = SheriffLocationSeedData
                        .Instance.Definitions.Where(location => location.Id is 2 or 3)
                        .ToArray(),
                },
            ]
        ).SeedAsync(dbContext, cancellationToken);

        dbContext.ChangeTracker.Clear();
        var existing = await dbContext.Locations.SingleAsync(location => location.Id == 2, cancellationToken);
        Assert.Equal("SS2", existing.AgencyId);
        Assert.Equal("Operationally renamed", existing.Name);
        Assert.Equal("9999", existing.JustinLocationCode);
        Assert.Equal(4, existing.RegionId);
        Assert.Equal("America/Edmonton", existing.Timezone);
        var added = await dbContext.Locations.SingleAsync(location => location.Id == 3, cancellationToken);
        Assert.Equal("SS3", added.AgencyId);
        Assert.Equal("Central Float Pool", added.Name);
    }

    [Fact]
    public async Task UserSeeder_DuplicateIdirNameAcrossDataSets_ThrowsIgnoringCase()
    {
        var seeder = new UserSeeder(
            new NullLogger<UserSeeder>(),
            [
                new UserSeedConfiguration
                {
                    Source = "one",
                    Definitions =
                    [
                        new()
                        {
                            Id = Guid.NewGuid(),
                            IdirName = "JDoe",
                            IsEnabled = true,
                            FirstName = "Jane",
                            LastName = "Doe",
                        },
                    ],
                },
                new UserSeedConfiguration
                {
                    Source = "two",
                    Definitions =
                    [
                        new()
                        {
                            Id = Guid.NewGuid(),
                            IdirName = "jdoe",
                            IsEnabled = true,
                            FirstName = "John",
                            LastName = "Doe",
                        },
                    ],
                },
            ]
        );

        var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            seeder.SeedAsync(null!, TestContext.Current.CancellationToken)
        );
        Assert.Contains("IdirName", exception.Message);
        Assert.Contains("one", exception.Message);
        Assert.Contains("two", exception.Message);
    }

    [Fact]
    public async Task RoleSeeder_DuplicateNameAcrossDataSets_ThrowsIgnoringCase()
    {
        var seeder = new RoleSeeder(
            new NullLogger<RoleSeeder>(),
            [
                new RoleSeedConfiguration
                {
                    Source = "one",
                    Definitions =
                    [
                        new()
                        {
                            Id = 1,
                            Name = "Manager",
                            Description = "",
                        },
                    ],
                },
                new RoleSeedConfiguration
                {
                    Source = "two",
                    Definitions =
                    [
                        new()
                        {
                            Id = 2,
                            Name = "manager",
                            Description = "",
                        },
                    ],
                },
            ]
        );

        var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            seeder.SeedAsync(null!, TestContext.Current.CancellationToken)
        );
        Assert.Contains("Name", exception.Message);
    }

    [Fact]
    public async Task RegionSeeder_DuplicateIdAcrossDataSets_Throws()
    {
        var seeder = new RegionSeeder(
            new NullLogger<RegionSeeder>(),
            [
                new RegionSeedConfiguration { Source = "one", Definitions = [new() { Id = 1, Name = "Central" }] },
                new RegionSeedConfiguration { Source = "two", Definitions = [new() { Id = 1, Name = "Central Two" }] },
            ]
        );

        var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            seeder.SeedAsync(null!, TestContext.Current.CancellationToken)
        );
        Assert.Contains("Id", exception.Message);
        Assert.Contains("one", exception.Message);
        Assert.Contains("two", exception.Message);
    }

    [Fact]
    public async Task LocationSeeder_DuplicateAgencyIdAcrossDataSets_ThrowsIgnoringCase()
    {
        var seeder = new LocationSeeder(
            new NullLogger<LocationSeeder>(),
            [
                new LocationSeedConfiguration
                {
                    Source = "one",
                    Definitions =
                    [
                        new()
                        {
                            Id = 1,
                            AgencyId = "SS1",
                            Name = "One",
                            Timezone = "America/Vancouver",
                        },
                    ],
                },
                new LocationSeedConfiguration
                {
                    Source = "two",
                    Definitions =
                    [
                        new()
                        {
                            Id = 2,
                            AgencyId = "ss1",
                            Name = "Two",
                            Timezone = "America/Vancouver",
                        },
                    ],
                },
            ]
        );

        var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            seeder.SeedAsync(null!, TestContext.Current.CancellationToken)
        );
        Assert.Contains("AgencyId", exception.Message);
    }

    [Fact]
    public async Task PermissionSeeder_DuplicateIdAcrossDataSets_ThrowsIgnoringCase()
    {
        var seeder = new PermissionSeeder(
            new NullLogger<PermissionSeeder>(),
            [
                new PermissionSeedConfiguration
                {
                    Source = "one",
                    Definitions =
                    [
                        new()
                        {
                            Id = "UsersView",
                            Group = "Users",
                            Description = "",
                        },
                    ],
                },
                new PermissionSeedConfiguration
                {
                    Source = "two",
                    Definitions =
                    [
                        new()
                        {
                            Id = "usersview",
                            Group = "Users",
                            Description = "",
                        },
                    ],
                },
            ]
        );

        var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            seeder.SeedAsync(null!, TestContext.Current.CancellationToken)
        );
        Assert.Contains("one", exception.Message);
        Assert.Contains("two", exception.Message);
    }
}
